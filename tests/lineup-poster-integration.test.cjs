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
  for (const file of ['schedule.js','balance.js','captain.js','team-pitch.js','match-ui.js']) {
    await page.addScriptTag({path:local(file)});
  }
  for (const file of ['captain.css','team-pitch.css']) await page.addStyleTag({path:local(file)});
  await page.evaluate(() => {
    const h = React.createElement, root = ReactDOM.createRoot(document.querySelector('main'));
    // Intercept the data at the share boundary, before any drawing or OS share action.
    window.LeagueLineupShare = ({poster}) => {
      window.captured = poster;
      return h('button',{'data-poster':true},'תמונת הקבוצות');
    };
    const {GameCard,TeamSplitDialog} = LeagueMatchUI({
      formatGameDate: () => 'יום רביעי · 23/12', buildTeamsShareText: () => 'חלוקה',
      TEAM_STYLES: ['א׳','ב׳','ג׳','ד׳'].map(name => ({name:'קבוצה '+name}))
    });
    const players = ['גדי','אורי','דוד','אורי','חיים','חסן','תומר','אדם'].map((full_name,i) => ({
      full_name,id:'private-'+i,phone:'private-phone',ratings_count:2,
      rating:[2.501,3.503,4.492,3.496,4.501,4.49,1.11,1.12][i],
      age:[22,24,29,32,35,38,71,75][i]
    }));
    window.active = players.slice(0,6);
    const waitlist = players.slice(6);
    const game = {id:'private-game',game_date:'2099-12-23',start_time:'20:00',end_time:'22:00',status:'open',field:'סינטטי'};
    const teams = [[0,1],[2,3],[4,5]].map(pair=>({avg:4.88,avgAge:74,players:pair.map(i=>({
      id:players[i].id,name:players[i].full_name,r:4.88,age:74
    }))}));
    window.show = (draft,overrides={},club={}) => ReactDOM.flushSync(()=>root.render(
      h(LeagueCaptain.Provider,{club},h(draft?TeamSplitDialog:GameCard,{
        isAdmin:true,game:draft?game:{...game,teams},roster:active,waitlist,...overrides
      }))));
    window.showLocked = rows => {
      const roster=[];
      const saved = rows.map(row=>({players:row.map(([rating,age])=>{
        const id='private-locked-'+roster.length, name='שחקן '+(roster.length+1);
        roster.push({id,full_name:name,age,rating,ratings_count:rating===null?0:3});
        return {id,name};
      })}));
      show(false,{roster,game:{...game,teams:saved,max_players:rows.length*6,status:'closed'}});
    };
  });
});
after(async () => { await browser?.close(); assert.deepEqual(errors,[]); });

async function poster() {
  assert.equal(await page.locator('[data-poster]').count(),1);
  const result = await page.evaluate(()=>window.captured);
  assert.doesNotMatch(JSON.stringify(result),/private-|4\.79|4\.88|1\.11|1\.12|"(id|age|avgAge|r|phone|ratings_count|peerAverages)":/);
  assert.deepEqual(result.bench,['תומר','אדם']);
  const pitch = page.locator('.yfpitch-team');
  for (const [i,team] of result.teams.entries()) {
    for (const player of team.players) assert.deepEqual(Object.keys(player),['name']);
    if(team.rating!==null) {
      const label = await pitch.nth(i).locator('.yfpitch-stats strong').first().textContent();
      assert.equal(label,team.rating+' ★');
    }
  }
  if(result.ratingGap!==null) {
    const gap = await page.locator('.yfpitch-balance .yfpitch-stats strong').first().textContent();
    assert.equal(gap,result.ratingGap+' ★');
  }
  if(result.ageGap!==null) {
    const ageGap = await page.locator('.yfpitch-balance .yfpitch-stats strong').nth(1).textContent();
    assert.equal(ageGap,result.ageGap+' שנים');
  }
  return result;
}

test('published image uses weighted ratings by ID and subtracts full-precision means before rounding',async()=>{
  await page.evaluate(()=>show(false,{peerAverages:new Map(active.map(p=>[p.id,4.79]))}));
  const result = await poster();
  assert.equal(result.draft,false);
  assert.equal(result.openingPair,null);
  assert.deepEqual(result.teams.map(t=>t.players.map(p=>p.name)),[['אורי','גדי'],['אורי','דוד'],['חיים','חסן']]);
  assert.deepEqual(result.teams.map(t=>t.rating),['3.00','3.99','4.50']);
  assert.equal(result.ratingGap,'1.49'); // Subtracting rounded labels would incorrectly give 1.50.
  assert.equal(result.ageGap,'13.5');
  await page.evaluate(()=>show(false,{isAdmin:false}));
  assert.equal(await page.locator('[data-poster]').count(),0);
  await page.evaluate(()=>show(false,{roster:active.slice(1)}));
  assert.equal(await page.locator('[data-poster]').count(),0);
});

test('the three six-player teams in the reported case show 3.68 each, 0.00 stars and half a year',async()=>{
  const rows=[3.6776,3.6773,3.6792].map((mean,i)=>
    [-1,1,-.5,.5,-.25,.25].map((delta,j)=>[mean+delta,[i===1?28:25,26,31,34,40,43][j]]));
  await page.evaluate(data=>showLocked(data),rows);
  const result=await poster();
  assert.deepEqual(result.teams.map(t=>t.rating),['3.68','3.68','3.68']);
  assert.equal(result.ratingGap,'0.00');
  assert.equal(result.ageGap,'0.5');
});

test('four teams use the active rated mean for an unrated teammate, excluding substitutes',async()=>{
  // The 11 rated players average 3.00. The first team gets (2+2+3)/3.
  const rows=[[2,2,null],[3,4,4],[3,3,3],[3,3,3]].map(team=>team.map(rating=>[rating,30]));
  await page.evaluate(data=>showLocked(data),rows);
  const result=await poster();
  assert.deepEqual(result.teams.map(t=>t.rating),['2.33','3.67','3.00','3.00']);
  assert.equal(result.ratingGap,'1.33');
});

test('incomplete team data cannot disclose the only score or imply a zero gap',async()=>{
  await page.evaluate(()=>show(false,{roster:active.map((p,i)=>i===0?{...p,ratings_count:0}:p)}));
  const partialScores = await poster();
  assert.deepEqual(partialScores.teams.map(t=>t.rating),[null,'3.99','4.50']);
  assert.equal(partialScores.ratingGap,null);
  assert.equal(partialScores.ageGap,'13.5');
  assert.doesNotMatch(JSON.stringify(partialScores),/3\.503/);
  await page.evaluate(()=>show(false,{roster:active.map((p,i)=>i===5?{...p,age:null}:p)}));
  const partialAges = await poster();
  assert.equal(partialAges.ageGap,null);
  assert.equal(partialAges.ratingGap,'1.49');
});

test('manager draft updates on a swap and disappears on a roster change',async()=>{
  await page.evaluate(()=>{
    window.named = active.map((p,i)=>({...p,full_name:'שחקן '+(i+1)}));
    show(true,{roster:named});
  });
  const before = await poster();
  assert.equal(before.draft,true);
  assert.equal(new Set(before.openingPair).size,2);
  const groups = page.locator('.yfpitch-team');
  for(const index of [0,1]) await groups.nth(index).getByRole('button').first().click();
  const afterSwap = await poster();
  assert.deepEqual(afterSwap.openingPair,before.openingPair);
  assert.notDeepEqual(afterSwap.teams,before.teams);
  for(const [i,team] of afterSwap.teams.entries()){
    const names = await groups.nth(i).locator('.yfpitch-name').allTextContents();
    assert.deepEqual(team.players.map(p=>p.name),names);
    const mean = await page.evaluate(names=>names.reduce((total,name)=>
      total+named.find(p=>p.full_name===name).rating,0)/names.length,names);
    assert.equal(team.rating,mean.toFixed(2));
  }
  await page.evaluate(()=>show(true,{roster:named.slice(1)}));
  assert.equal(await page.locator('[data-poster]').count(),0);
});

test('draft, published image and public match retain the drawn opening teams',async()=>{
  for(const count of [3,4]){
    await page.evaluate(count=>{
      show(false);
      window.fixtureGame={id:'persist',game_date:'2099-12-23',start_time:'20:00',end_time:'22:00',status:'open',max_players:count*6};
      show(true,{game:fixtureGame,onSave:async (_,teams)=>{window.persisted=structuredClone(teams);return true;}});
    },count);
    const before=await poster();
    const sides=page.locator('.yfm-opener strong');
    const labels=before.openingPair.map(i=>before.teams[i].name);
    assert.equal(new Set(labels).size,2);
    assert.deepEqual(await sides.allTextContents(),labels);
    await page.getByRole('button',{name:/שמור ונעל/}).click();
    await page.evaluate(()=>show(false,{game:{...fixtureGame,teams:persisted}}));
    const published=await poster();
    assert.deepEqual(published.openingPair,before.openingPair);
    assert.deepEqual(await sides.allTextContents(),labels);
    await page.evaluate(()=>show(false,{isAdmin:false,game:{...fixtureGame,teams:persisted}}));
    assert.deepEqual(await sides.allTextContents(),labels);
    await page.evaluate(()=>show(false,{game:{...fixtureGame,teams:persisted.map(t=>({...t,opens_match:true}))}}));
    assert.equal((await poster()).openingPair,null);
    assert.equal(await sides.count(),0);
  }
});

test('an unrated draft cannot expose the only real rating via neutral fallback scores',async()=>{
  await page.evaluate(()=>{
    show(false);
    show(true,{roster:active.map((p,i)=>i===0?p:{...p,ratings_count:0,rating:null})});
  });
  const result=await poster();
  assert.deepEqual(result.teams.map(team=>team.rating),[null,null,null]);
  assert.equal(result.ratingGap,null);
});

test('captain bands follow the current player ID across duplicate names, rosters, swaps and the share boundary',async()=>{
  await page.evaluate(()=>{
    window.club = {captains:{'private-1':'owner','private-3':'manager','private-6':'manager'}};
    show(false,{},club);
  });
  const model=await page.evaluate(()=>captured);
  assert.deepEqual(model.teams.map(t=>t.players),[
    [{name:'אורי',band:'gold'},{name:'גדי'}],
    [{name:'אורי',band:'white'},{name:'דוד'}],
    [{name:'חיים'},{name:'חסן'}]
  ]);
  assert.doesNotMatch(JSON.stringify(model),/private-|owner|manager/);
  assert.deepEqual(model.bench,['תומר','אדם']);
  assert.equal(await page.locator('.yfm-participants .yfc-captain').count(),3);
  await page.evaluate(()=>show(false,{isAdmin:false},club));
  assert.equal(await page.locator('.yfm-roster .yfc-captain').count(),3);
  const bands=page.locator('.yfpitch-player .yfc-captain');
  assert.equal(await bands.count(),2);
  assert.ok(await bands.evaluateAll(nodes=>nodes.every(node=>{
    const box=node.getBoundingClientRect(), card=node.parentElement;
    return box.right<=card.getBoundingClientRect().right && box.bottom<=card.querySelector('.yfpitch-name').getBoundingClientRect().top;
  })));
  await page.evaluate(()=>show(false,{pane:'attendance',attendanceDb:{},attendanceRows:active,now:Date.UTC(2100,0,1)},club));
  await page.locator('.yfm-checkin-name .yfc-captain').first().waitFor();
  assert.equal(await page.locator('.yfm-checkin-name .yfc-captain').count(),2);
  await page.evaluate(()=>show(true,{},club));
  const owner=page.locator('.yfpitch-player:has(.yfc-captain-owner)');
  const before=await page.evaluate(()=>captured.teams.findIndex(t=>t.players.some(p=>p.band==='gold')));
  await owner.click();
  await page.locator('.yfpitch-field').nth((before+1)%3).getByRole('button').first().click();
  assert.equal(await page.evaluate(()=>captured.teams.findIndex(t=>t.players.some(p=>p.band==='gold'))),(before+1)%3);
  await page.evaluate(()=>show(false));
  await poster();
  assert.equal(await page.locator('.yfc-captain').count(),0);
});
