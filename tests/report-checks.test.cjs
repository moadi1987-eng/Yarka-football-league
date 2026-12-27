const {test}=require('node:test');
const assert=require('node:assert/strict');
const {check}=require('../report-checks.js');

const row=(player_id,team_no,wins,goals=0,assists=0,saves=0)=>
  ({player_id,team_no,wins,goals,assists,saves});
const rounds=[
  {a:1,b:3,ga:2,gb:1,winner:1},
  {a:1,b:2,ga:1,gb:1,winner:2},
  {a:2,b:3,ga:0,gb:0,winner:2},
  {a:2,b:1,ga:0,gb:1,winner:1}
];
const official={rounds,finalized:true,team_count:3,unmarked:0,duration_minutes:28};
const base=[row('a',1,2,3,1),row('b',1,2,1,3),row('c',2,2,1),row('d',3,0,1)];

test('wins include shootouts, but penalty kicks add neither goals nor assists',()=>{
  const out=check(base,official);
  assert.deepEqual(out.general,{level:'ok',messages:[],alerts:[],incomplete:false,estimatedRounds:null});
  assert.deepEqual(Object.values(out.byTeam).map(t=>[t.officialWins,t.officialGoals,t.level]),
    [[2,4,'ok'],[2,1,'ok'],[0,1,'ok']]);
  assert.equal(out.byTeam[1].reported,2);
  assert.equal(out.byTeam[1].assists,4);
  assert.equal(out.byPlayer.a.level,'ok');
});

test('a team overcount does not arbitrarily blame either scorer',()=>{
  const result=check([row('a',1,2,3),row('b',1,2,2)],official);
  assert.equal(result.byTeam[1].level,'error');
  assert.match(result.byTeam[1].messages.join(' '),/שערים/);
  assert.equal(result.byPlayer.a.level,'ok');
  assert.equal(result.byPlayer.b.level,'ok');
});

test('assists cannot outnumber team goals or involve the same scorer and assister',()=>{
  const result=check([row('a',1,2,3,2),row('b',1,2,1,3)],official);
  assert.equal(result.byTeam[1].level,'error');
  assert.equal(result.byPlayer.a.level,'error');
  assert.equal(result.byPlayer.b.level,'ok');
  assert.match(result.byTeam[1].messages.join(' '),/בישולים/);
  assert.match(result.byPlayer.a.messages.join(' '),/לבשל/);
  const noFinal=check([row('a',1,2,3,2),row('b',1,2,1)],{...official,finalized:false});
  assert.equal(noFinal.byTeam[1].level,'error');
  assert.notEqual(noFinal.byPlayer.a.level,'error');
});

test('missing submissions, unmarked attendance and unknown teams cannot be inferred as zero',()=>{
  const partial=[row('a',1,2,1,2),row('missing',1,null,null,null,null)];
  const result=check(partial,{...official,finalized:false});
  assert.equal(result.byTeam[1].reported,1);
  assert.equal(result.byTeam[1].level,'ok');
  assert.equal(result.byTeam[1].incomplete,true);
  assert.equal(result.byTeam[1].officialGoals,null);
  assert.equal(result.byPlayer.missing.incomplete,true);
  assert.equal(result.byTeam[2].goals,null);
  assert.equal(check([partial[0]],{...official,finalized:false,unmarked:2}).byTeam[1].incomplete,true);
  const unknown=check([partial[0],row('sub',null,0,4)],{...official,finalized:false});
  assert.equal(unknown.byPlayer.sub.incomplete,true);
  assert.equal(unknown.byTeam[1].incomplete,true);
  const final=check(partial,official);
  assert.equal(final.byTeam[1].incomplete,true);
  assert.equal(check([row('a',1,2,5),partial[1]],official).byPlayer.a.level,'error');
});

test('compare raw wins without adding them up per teammate, including the fourth team',()=>{
  const reports=[row('x',4,0),row('y',4,1)];
  const context={...official,team_count:4,rounds:[{a:1,b:4,ga:0,gb:0,winner:4}]};
  const final=check(reports,context);
  assert.equal(final.byTeam[4].level,'error');
  assert.equal(final.byPlayer.x.level,'error');
  assert.equal(final.byPlayer.y.level,'ok');
  const partial=check(reports,{...context,finalized:false});
  assert.equal(partial.byTeam[4].level,'warning');
  assert.equal(partial.byTeam[4].officialWins,null);
});

test('without a scorebook, only complete consistent win counts establish a goal ceiling',()=>{
  const context={...official,finalized:false,rounds:[]};
  const players=[row('a',1,4,6),row('b',1,4,5),row('c',2,1),row('d',3,1)];
  const out=check(players,context);
  assert.equal(out.byTeam[1].level,'error');
  assert.match(out.byTeam[1].messages.join(' '),/10/);
  assert.notEqual(check(players.slice(0,3),context).byTeam[1].level,'error');
  assert.notEqual(check(players,{...context,unmarked:1}).byTeam[1].level,'error');
  assert.notEqual(check([...players,row('sub',2,2)],context).byTeam[1].level,'error');
});

test('only full seven-minute rounds contribute to the minimum time',()=>{
  assert.equal(check(base,{...official,duration_minutes:20}).general.level,'warning');
  assert.equal(check(base,{...official,duration_minutes:21}).general.level,'ok');
  assert.equal(check(base,{...official,elapsed_minutes:10}).general.alerts.length,1);
  const fast={...official,rounds:Array(18).fill(rounds[0]),duration_minutes:20};
  assert.equal(check(base,fast).general.level,'ok');
});

test('without a finalized scorebook, time remains a warning and requires complete reports',()=>{
  const context={team_count:3,unmarked:0,duration_minutes:60,elapsed_minutes:27};
  const rows=[row('a',1,5,2),row('b',2,0),row('c',3,0)];
  const initial=check(rows,context);
  assert.equal(initial.general.level,'warning');
  assert.match(initial.general.alerts.join(' '),/28 דקות/);
  assert.deepEqual(check(rows,{...context,unmarked:1}).general.alerts,[]);
  assert.deepEqual(check(rows,{...context,elapsed_minutes:28}).general.alerts,[]);
});

test('prior approved averages only raise warnings with sufficient personal history',()=>{
  const history={a:{n:5,goals:0,assists:0,saves:2,wins:1}};
  const reports=[row('a',1,3,3,3,8)];
  const context={history,unmarked:1,team_count:3};
  const result=check(reports,context);
  assert.equal(result.byPlayer.a.level,'warning');
  const messages=result.byPlayer.a.messages.join(' ');
  assert.match(messages,/הצלות/);
  assert.match(messages,/שערים/);
  assert.match(messages,/בישולים/);
  assert.doesNotMatch(messages,/ניצחונות/);
  assert.equal(check([row('a',1,4,0,0,7)],context).byPlayer.a.level,'warning');
  assert.equal(check([row('a',1,3,0,0,7)],context).byPlayer.a.level,'ok');
  assert.equal(check(reports,{...context,history:{a:{...history.a,n:4}}}).byPlayer.a.level,'ok');
});

test('invalid or missing scorebooks never become an authoritative zero',()=>{
  for(const scores of [undefined,[],[{a:1,b:2,ga:2,gb:2,winner:2}],[{a:1,b:2,ga:1,gb:1,winner:null}]]){
    const out=check(base,{...official,rounds:scores});
    assert.equal(out.general.incomplete,true);
    assert.equal(out.byTeam[1].officialGoals,null);
    assert.notEqual(out.byPlayer.a.level,'error');
  }
});

test('alerts exclude missing data alone and findings about other players',()=>{
  const rows=[row('a',1,2,1),row('b',1,null,null,null,null)];
  const partial=check(rows,{...official,unmarked:2});
  assert.deepEqual(partial.general.alerts,[]);
  assert.deepEqual(partial.byTeam[1].alerts,[]);
  assert.deepEqual(partial.byPlayer.b.alerts,[]);
  const full=check([...rows,row('c',1,3,1)],official);
  assert.equal(full.byPlayer.c.alerts.length,1);
  assert.deepEqual(full.byPlayer.a.alerts,[]);
  assert.equal(full.byTeam[1].alerts.length,1);
});

const onlyReports={team_count:3,unmarked:0,duration_minutes:120};
test('report-only checks estimate rotation with one count per team, even on partial reports',()=>{
  const players=[row('a',1,4,3),row('b',1,4,1),row('c',2,1,2),row('d',3,1,1)];
  const out=check(players,onlyReports);
  assert.equal(out.general.estimatedRounds,6);
  assert.equal(out.general.incomplete,false);
  assert.deepEqual(out.general.messages,[]);
  assert.deepEqual(Object.values(out.byTeam).map(t=>[t.estimatedWins,t.maxPlayed,t.maxGoals,t.absoluteMaxGoals]),
    [[4,5,9,10],[1,4,5,7],[1,4,5,7]]);
  const partial=check([...players,row('e',1,null,null,null,null)],onlyReports);
  assert.equal(partial.general.estimatedRounds,6);
  assert.equal(partial.general.incomplete,true);
  assert.equal(partial.byTeam[1].maxGoals,9);
  for(const item of [partial.general,...Object.values(partial.byTeam),...Object.values(partial.byPlayer)]){
    assert.equal(item.level,'ok');
    assert.deepEqual(item.alerts,[]);
  }
  const absent=check(players.slice(0,-1),onlyReports);
  assert.equal(absent.general.estimatedRounds,null);
  assert.equal(absent.byTeam[1].maxGoals,null);
  assert.equal(absent.byTeam[3].estimatedWins,null);
  assert.equal(absent.byTeam[3].maxPlayed,null);
});

test('rotation alone is advisory, impossible absolute overcounts require complete agreement',()=>{
  const cases=[row('a',1,4,10),row('c',2,1),row('d',3,1)];
  const caution=check(cases,onlyReports);
  assert.equal(caution.byTeam[1].level,'warning');
  assert.match(caution.byTeam[1].alerts.join(' '),/9/);
  cases[0].goals=11;
  assert.equal(check(cases,onlyReports).byTeam[1].level,'error');
  const disputed=check([...cases,row('b',1,7)],onlyReports);
  assert.equal(disputed.general.estimatedRounds,6);
  assert.equal(disputed.byTeam[1].estimatedWins,4);
  assert.equal(disputed.byTeam[1].level,'warning');
  assert.equal(disputed.byTeam[1].alerts.length,2);
  const partial=check([...cases,row('f',3,null,null,null,null)],onlyReports);
  assert.equal(partial.byTeam[1].level,'warning');
  assert.equal(partial.byTeam[1].alerts.length,1);
});

test('partial individual goals plus assists can exceed estimated team goals without establishing fault',()=>{
  const out=check([row('a',1,1,3,3),row('b',1,null,null,null,null),row('c',2,0),row('d',3,1)],onlyReports);
  assert.equal(out.byTeam[1].maxGoals,3);
  assert.equal(out.byTeam[1].level,'warning');
  assert.equal(out.byPlayer.a.level,'ok');
});

test('valid winner-stays rotations never breach the report-only ceiling',()=>{
  for(const count of [3,4])for(let sequence=0;sequence<64;sequence++){
    const players=Array.from({length:count},(_,i)=>row('id'+i,i+1,0));
    const queue=[...players];
    for(let n=0;n<6;n++){
      const a=queue.shift(),b=queue.shift();
      const [winner,loser]=sequence&(1<<n)?[a,b]:[b,a];
      winner.wins++;
      winner.goals+=2;
      loser.goals++;
      queue.push(loser);
      queue.unshift(winner);
    }
    const result=check(players,{...onlyReports,team_count:count});
    assert.equal(result.general.estimatedRounds,6);
    assert.deepEqual(result.general.alerts,[]);
    assert.ok(Object.values(result.byTeam).every(t=>t.level==='ok' && t.goals<=t.maxGoals));
  }
});
