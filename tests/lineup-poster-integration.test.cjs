const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const local = file => path.resolve(__dirname, '..', file);
let browser, page;
const errors = [];

before(async () => {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  page = await browser.newPage({viewport:{width:390,height:844},timezoneId:'Asia/Jerusalem'});
  page.setDefaultTimeout(3000);
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => route.abort());
  await page.setContent('<!doctype html><html dir="rtl" lang="he"><main></main></html>');
  for (const lib of ['react','react-dom']) {
    await page.addScriptTag({path:path.join(path.dirname(require.resolve(lib)),'umd',lib+'.production.min.js')});
  }
  for (const file of ['schedule.js','balance.js','team-pitch.js','match-ui.js']) {
    await page.addScriptTag({path:local(file)});
  }
  await page.evaluate(() => {
    const h = React.createElement, root = ReactDOM.createRoot(document.querySelector('main'));
    // Intercept the data at the share boundary, before any drawing or OS share action.
    window.LeagueLineupShare = ({poster}) => {
      window.captured = poster;
      return h('button',{'data-poster':true},'תמונת הקבוצות');
    };
    const {GameCard,TeamSplitDialog} = LeagueMatchUI({
      formatGameDate: () => 'יום רביעי · 23/12', buildTeamsShareText: () => 'חלוקה',
      TEAM_STYLES: ['א׳','ב׳','ג׳'].map(name => ({name:'קבוצה '+name}))
    });
    const players = ['גדי','אורי','דוד','אורי','חיים','חסן','תומר','אדם'].map((full_name,i) => ({
      full_name,id:'private-'+i,phone:'private-phone',rating:4.79,ratings_count:2,
      age:[22,24,29,32,35,38,71,75][i]
    }));
    window.active = players.slice(0,6);
    const waitlist = players.slice(6);
    window.peers = new Map(players.map((p,i)=>[p.id,[2.501,3.503,4.492,3.496,4.501,4.49,1.11,1.12][i]]));
    const game = {id:'private-game',game_date:'2099-12-23',start_time:'20:00',end_time:'22:00',status:'open',field:'סינטטי'};
    const teams = [[0,1],[2,3],[4,5]].map(pair=>({avg:4.88,avgAge:74,players:pair.map(i=>({
      id:players[i].id,name:players[i].full_name,r:4.88,age:74
    }))}));
    window.show = (draft,overrides={}) => ReactDOM.flushSync(()=>root.render(h(draft?TeamSplitDialog:GameCard,{
      isAdmin:true,game:draft?game:{...game,teams},roster:active,waitlist,peerAverages:peers,...overrides
    })));
  });
});
after(async () => { await browser?.close(); assert.deepEqual(errors,[]); });

async function poster() {
  assert.equal(await page.locator('[data-poster]').count(),1);
  const result = await page.evaluate(()=>window.captured);
  assert.doesNotMatch(JSON.stringify(result),/private-|4\.79|4\.88|1\.11|1\.12|"(id|age|avgAge|r|phone|ratings_count|peerAverages)":/);
  assert.deepEqual(result.bench,['תומר','אדם']);
  for (const player of result.teams.flatMap(t=>t.players)) {
    assert.deepEqual(Object.keys(player),['name']);
  }
  return result;
}

test('published image matches duplicate names by ID, uses peer scores and keeps the roster private',async()=>{
  await page.evaluate(()=>show(false));
  const result = await poster();
  assert.equal(result.draft,false);
  assert.deepEqual(result.teams.map(t=>t.players.map(p=>p.name)),[['אורי','גדי'],['אורי','דוד'],['חיים','חסן']]);
  assert.deepEqual(result.teams.map(t=>t.rating),['3.00','3.99','4.50']);
  assert.equal(result.ratingGap,'1.50'); // the raw spread rounds to 1.49
  assert.equal(result.ageGap,'13.5');
  await page.evaluate(()=>show(false,{isAdmin:false}));
  assert.equal(await page.locator('[data-poster]').count(),0);
  await page.evaluate(()=>show(false,{roster:active.slice(1)}));
  assert.equal(await page.locator('[data-poster]').count(),0);
});

test('incomplete team data cannot disclose the only score or imply a zero gap',async()=>{
  await page.evaluate(()=>show(false,{peerAverages:new Map(peers).set(active[0].id,null)}));
  const partialScores = await poster();
  assert.deepEqual(partialScores.teams.map(t=>t.rating),[null,'3.99','4.50']);
  assert.equal(partialScores.ratingGap,null);
  assert.equal(partialScores.ageGap,'13.5');
  assert.doesNotMatch(JSON.stringify(partialScores),/3\.503/);
  await page.evaluate(()=>show(false,{roster:active.map((p,i)=>i===5?{...p,age:null}:p)}));
  const partialAges = await poster();
  assert.equal(partialAges.ageGap,null);
  assert.equal(partialAges.ratingGap,'1.50');
});

test('manager draft updates on a swap and disappears on a roster change',async()=>{
  await page.evaluate(()=>{
    window.named = active.map((p,i)=>({...p,full_name:'שחקן '+(i+1)}));
    show(true,{roster:named});
  });
  const before = await poster();
  assert.equal(before.draft,true);
  const groups = page.locator('.yfpitch-team');
  for(const index of [0,1]) await groups.nth(index).getByRole('button').first().click();
  const afterSwap = await poster();
  assert.notDeepEqual(afterSwap.teams,before.teams);
  for(const [i,team] of afterSwap.teams.entries()){
    const names = await groups.nth(i).locator('.yfpitch-name').allTextContents();
    assert.deepEqual(team.players.map(p=>p.name),names);
    const mean = await page.evaluate(names=>names.reduce((total,name)=>
      total+peers.get(named.find(p=>p.full_name===name).id),0)/names.length,names);
    assert.equal(team.rating,new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}).format(mean));
  }
  await page.evaluate(()=>show(true,{roster:named.slice(1)}));
  assert.equal(await page.locator('[data-poster]').count(),0);
});
