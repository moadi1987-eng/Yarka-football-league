// Run the real manager panel and save flow offline with a small Supabase fixture.
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const local = file => path.resolve(__dirname, '..', file);
let browser, page;
const errors = [];
const button = (name, root = page) => root.getByRole('button', { name });
const player = name => page.locator('.yl-reviews article').filter({ hasText: name });
const credit = name => player(name).locator('.yl-review-credit');
const team = name => page.getByRole('region', { name, exact: true });
const writes = () => page.evaluate(() => mutations);
const row = (name, group, wins, changes = {}) => ({
  game_id:'g1', game_date:'2026-12-23', start_time:'20:00:00', team_count:3, team_no:group,
  player_id:name, full_name:name, snapshot:'s1', conflict:false, team_wins:wins, approved_wins:null,
  ...(wins == null ? { wins:null, goals:null, assists:null, saves:null, revision:null, approved:null } :
    { wins, goals:3, assists:1, saves:0, revision:2, approved:false }), ...changes
});
const draw = async rows => {
  await page.evaluate(rows => render(rows), rows);
  await button(/דיווחי משחק לאישור/).click();
  await page.locator('.yl-reviews article').first().waitFor();
};

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  page = await browser.newPage({ viewport:{ width:320, height:780 } });
  page.setDefaultTimeout(2500);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => { errors.push(route.request().url()); return route.abort(); });
  const base = fs.readFileSync(local('index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html dir="rtl" lang="he"><meta charset="utf8">' + base +
    '<main style="margin:16px"></main></html>');
  for (const lib of ['react', 'react-dom']) {
    await page.addScriptTag({ path:path.join(path.dirname(require.resolve(lib)), 'umd', lib + '.production.min.js') });
  }
  for (const css of ['league.css', 'match-reviews.css']) await page.addStyleTag({ path:local(css) });
  for (const js of ['profile-access.js', 'match-reviews.js']) await page.addScriptTag({ path:local(js) });
  await page.evaluate(() => {
    const root = ReactDOM.createRoot(document.querySelector('main'));
    let seq = 0;
    window.render = (rows, paging, options = {}) => {
      Object.assign(window, { mutations:[], prompts:[], ranges:[], filters:[], summaries:[], confirmChanges:false, stale:false, changed:0, opened:null });
      window.confirm = text => { prompts.push(text); return confirmChanges; };
      const db = { rpc:async (name, args) => {
        if (name === 'admin_match_win_review') return { data:structuredClone(rows) };
        mutations.push([name,args]);
        const game = rows.filter(r => r.game_id === args.p_game);
        game.forEach(r => { r.snapshot = 's' + (mutations.length + 1); });
        if (stale) return { error:{ code:'40001', message:'private server text' } };
        const r = game.find(r => r.player_id === args.p_player);
        if (name === 'league_save_report') { r.approved = true; r.revision++; }
        if (name === 'admin_set_played_team') { r.team_no = args.p_team; if (r.approved) r.approved = false; }
        for (const member of game) {
          const reports = game.filter(a => a.team_no === member.team_no && a.wins != null);
          const approved = reports.filter(a => a.approved);
          member.approved_wins = approved.length ? Math.min(...approved.map(a => a.wins)) : null;
        }
        return { data:name === 'admin_set_played_team' ? true : { id:args.p_player } };
      }};
      if (paging) db.rpc = name => ({
        ...(paging === 'filtered' && { eq(column,value) {
          filters.push([column,value]);
          rows=rows.filter(row=>row[column]===value);
          return this;
        } }),
        range: async (first,last) => {
        ranges.push([name,first,last]);
        const data = structuredClone(paging === 'ignored' ? rows.slice(0,500) : rows.slice(first,last+1));
        if (first && paging === 'changed') data[0].snapshot = 's2';
        return { data };
      }});
      const key=++seq;
      const onSummary = result=>summaries.push(result);
      window.changeScope = props=>ReactDOM.flushSync(() => root.render(React.createElement(LeagueMatchReviews, {
        key, db, onPlayer:id => { opened = id; }, onApprove:() => { changed++; }, showToast:() => {}, onSummary, ...props
      })));
      changeScope(options);
    };
  });
});
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
});

test('compare within one game and team, distinguish missing from zero and use only approved wins for ratings', async () => {
  const first = { conflict:true, team_wins:0, approved_wins:3 };
  await draw([row('דני',1,0,first), row('אבי',1,3,{ ...first, approved:true }),
    row('רן',1,null,first), row('משה',2,0), row('גל',null,2),
    row('טל',2,5,{ game_id:'g2', game_date:'2026-12-16', approved:true })]);
  assert.equal(await page.locator('.yl-count').textContent(),'3');
  assert.match(await team('קבוצה א׳').innerText(),/דיווחים שונים/);
  assert.match(await team('קבוצה א׳').innerText(),/הנמוך ביותר.*0/);
  assert.match(await team('קבוצה א׳').innerText(),/לדירוג.*3/);
  assert.doesNotMatch(await team('קבוצה ב׳').innerText(),/דיווחים שונים/);
  assert.match(await player('אבי').innerText(),/מאושר/);
  assert.match(await player('רן').innerText(),/טרם דיווח/);
  assert.match(await credit('רן').innerText(),/3 ניצחונות/);
  assert.equal(await button(/אישור הדיווח/,player('רן')).count(),0);
  assert.match(await player('דני').innerText(),/0 ניצחונות/);
  assert.match(await credit('דני').innerText(),/3 ניצחונות/);
  assert.equal(await credit('משה').count(),0);
  assert.equal(await credit('גל').count(),0);
  assert.ok(await button(/אישור הדיווח/,player('גל')).isDisabled());
  await button(/בדיקה בפרופיל/,player('משה')).click();
  assert.equal(await page.evaluate(() => opened),'משה');
  await button(/אישור הדיווח/,player('דני')).click();
  await player('דני').getByText('מאושר',{ exact:true }).waitFor();
  assert.match(await team('קבוצה א׳').innerText(),/לדירוג.*0/);
  assert.match(await credit('רן').innerText(),/0 ניצחונות/);
  assert.match(await player('אבי').innerText(),/דיווח על 3 ניצחונות/);
  assert.match(await credit('אבי').innerText(),/0 ניצחונות/);
  assert.deepEqual(await writes(),[['league_save_report',{ p_player:'דני',p_game:'g1',p_revision:2,
    p_admin:true,p_access:null,p_stats:{ goals:3,assists:1,saves:0,wins:0 } }]]);
  assert.equal(await page.locator('.yl-count').textContent(),'2');
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.yl-reviews, .yl-review-body, article')]
    .every(el => el.scrollWidth <= el.clientWidth) && document.documentElement.scrollWidth <= innerWidth));
});

test('an unreported substitute receives the approved result for the team played, with no extra report', async () => {
  await draw([row('ליאור',null,null), row('יובל',1,1,{ approved:true,approved_wins:1 }),
    row('אמיר',2,4,{ approved:true,approved_wins:4 }), row('ארז',3,null)]);
  assert.match(await page.locator('.yl-review-info').innerText(),/גם בלי דיווח אישי/);
  for(const who of ['ליאור','ארז']){
    assert.equal(await credit(who).count(),0);
    assert.match(await player(who).innerText(),/טרם דיווח/);
    assert.doesNotMatch(await player(who).innerText(),/\d/);
  }
  await page.evaluate(() => { confirmChanges = true; });
  const select = player('ליאור').getByRole('combobox');
  await select.selectOption('1');
  await credit('ליאור').filter({hasText:/ניצחון אחד/}).waitFor();
  await select.selectOption('2');
  await credit('ליאור').filter({hasText:/4 ניצחונות/}).waitFor();
  assert.match(await player('ליאור').innerText(),/טרם דיווח/);
  assert.equal(await page.locator('.yl-count').textContent(),'0');
  assert.deepEqual((await writes()).map(([fn])=>fn),['admin_set_played_team','admin_set_played_team']);
});

test('stale assignment reloads the game and approving sends the raw wins, even if the minimum is lower', async () => {
  await draw([row('דני',1,1,{ conflict:true }),row('אבי',1,2,{ conflict:true,team_wins:1 })]);
  const select = player('אבי').getByRole('combobox');
  await page.evaluate(() => { confirmChanges = true; stale = true; });
  await select.selectOption('2');
  await page.getByRole('alert').filter({ hasText:/השתנ/ }).waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(),/private server text/);
  await page.evaluate(() => { stale = false; });
  assert.equal(await select.inputValue(),'1');
  await button(/אישור הדיווח/,player('אבי')).click();
  await player('אבי').getByText('מאושר',{ exact:true }).waitFor();
  assert.equal((await writes())[1][1].p_stats.wins,2);
  assert.equal(await page.getByRole('alert').count(),0);
  assert.equal(await page.locator('.yl-count').textContent(),'1');
});

test('assignment needs an explicit group, works for substitutes and warns before moving approved players', async () => {
  await draw([row('גל',null,null,{team_count:4}),row('אבי',3,2,{approved:true,team_count:4})]);
  const select = name => player(name).getByRole('combobox');
  assert.equal(await select('גל').inputValue(),'');
  await page.evaluate(() => { confirmChanges = true; });
  await select('גל').selectOption('4');
  await team('קבוצה ד׳').getByText('גל',{exact:true}).waitFor();
  await page.evaluate(() => { confirmChanges = false; });
  await select('אבי').selectOption('1');
  assert.match(await page.evaluate(() => prompts.at(-1)),/אישור מחדש/);
  assert.equal(await select('אבי').inputValue(),'3');
  assert.deepEqual(await writes(),[['admin_set_played_team',{p_game:'g1',p_team:4,p_player:'גל',p_snapshot:'s1'}]]);
  await page.evaluate(() => { confirmChanges = true; });
  await select('אבי').selectOption('4');
  await team('קבוצה ד׳').getByText('אבי',{exact:true}).waitFor();
  assert.deepEqual((await writes()).at(-1),['admin_set_played_team',{p_game:'g1',p_team:4,p_player:'אבי',p_snapshot:'s2'}]);
  await draw([row('תום',1,1)]);
  assert.equal(await select('תום').locator('[value="4"]').count(),0);
});

test('read the full roster in pages, reject duplicate or changed teams instead of showing partial counts', async () => {
  const rows = Array.from({length:501},(_,i) => row('שחקן '+i,1,1,{ game_id:'g'+Math.floor(i/18) }));
  const ranges = [['admin_match_win_review',0,499],['admin_match_win_review',500,999]];
  for (const [mode,count] of [['ok','501'],['ignored','!'],['changed','!']]) {
    await page.evaluate(args => render(...args), [rows,mode]);
    await page.waitForFunction(count => document.querySelector('.yl-count').textContent===count,count);
    assert.deepEqual(await page.evaluate(() => ranges),ranges);
  }
  await page.evaluate(rows => render(rows.slice(0,5),'ok'), rows);
  await page.waitForFunction(() => document.querySelector('.yl-count').textContent==='5');
  assert.deepEqual(await page.evaluate(() => ranges),ranges.slice(0,1));
});

test('a focused match filters before pagination and never counts reports from another game',async () => {
  const matches = [row('גיא',1,5),row('גיל',null,2),row('עומר',2,1,{game_id:'g2'}),row('עמית',2,3,{game_id:'g2',approved:true}),
    row('לב',null,null,{game_id:'g2'})];
  await page.evaluate(rows=>render(rows,'filtered',{gameId:'g2',openByDefault:true}),matches);
  await player('עומר').waitFor();
  assert.deepEqual(await page.evaluate(()=>filters),[['game_id','g2']]);
  assert.equal(await page.locator('.yl-count').textContent(),'1');
  assert.equal(await player('גיא').count(),0);
  await page.waitForFunction(()=>summaries.at(-1)?.gameId==='g2');
  assert.deepEqual(await page.evaluate(()=>summaries.at(-1)),{
    gameId:'g2',present:3,reported:2,pending:1,approved:1,unassigned:1
  });
});

test('without server filtering the selected game alone supports approval, assignment, and switching',async () => {
  await page.evaluate(rows=>render(rows,null,{gameId:'g2',openByDefault:true}),[
    row('דני',1,0),row('יעקב',1,2),row('דני',null,3,{game_id:'g2'})
  ]);
  await player('דני').waitFor();
  assert.equal(await player('יעקב').count(),0);
  assert.equal(await page.locator('.yl-count').textContent(),'1');
  await page.evaluate(()=>{confirmChanges=true;});
  await player('דני').getByRole('combobox').selectOption('1');
  await team('קבוצה א׳').getByText('דני',{exact:true}).waitFor();
  await button(/אישור הדיווח/,player('דני')).click();
  await page.waitForFunction(()=>summaries.at(-1)?.approved===1);
  assert.equal(await page.locator('.yl-count').textContent(),'0');
  assert.deepEqual((await writes()).map(([rpc,args])=>[rpc,args.p_game]),[
    ['admin_set_played_team','g2'],['league_save_report','g2']
  ]);
  await page.evaluate(()=>changeScope({gameId:'g1',openByDefault:true}));
  await player('יעקב').waitFor();
  assert.equal(await page.locator('.yl-count').textContent(),'2');
  await page.evaluate(()=>changeScope({gameId:'missing',openByDefault:true}));
  await page.waitForFunction(()=>summaries.at(-1)?.gameId==='missing');
  assert.equal(await page.locator('.yl-reviews article').count(),0);
  assert.equal(await page.locator('.yl-count').textContent(),'0');
});

test('client filtering paginates through unrelated rows without repeating the first page',async () => {
  const rows = Array.from({length:501},(_,i) => row('שחקן '+i,1,1,{ game_id:i===500?'g2':'g1' }));
  await page.evaluate(rows=>render(rows,'ok',{gameId:'g2',openByDefault:true}),rows);
  await player('שחקן 500').waitFor();
  assert.equal(await page.locator('.yl-count').textContent(),'1');
  assert.equal(await page.locator('.yl-reviews article').count(),1);
  assert.deepEqual(await page.evaluate(()=>ranges),[['admin_match_win_review',0,499],['admin_match_win_review',500,999]]);
});

test('a delayed request for the old game cannot replace a newly selected game',async () => {
  await page.evaluate(rows=>{
    const db={rpc:()=>({eq:(_,id)=>id==='g1'
      ? new Promise(resolve=>{window.resolveOld=()=>resolve({data:[rows[0]]});})
      : Promise.resolve({data:[rows[1]]})})};
    render(rows);
    changeScope({db,gameId:'g1',openByDefault:true});
  },[row('דני',1,4),row('רוני',2,2,{game_id:'g2',approved:true})]);
  await page.waitForFunction(()=>!!window.resolveOld);
  await page.evaluate(()=>changeScope({gameId:'g2',openByDefault:true}));
  await player('רוני').waitFor();
  await page.evaluate(async()=>{ resolveOld(); await new Promise(requestAnimationFrame); });
  assert.equal(await player('דני').count(),0);
  assert.equal(await page.locator('.yl-count').textContent(),'0');
  assert.equal(await page.evaluate(()=>summaries.at(-1)?.gameId),'g2');
});
