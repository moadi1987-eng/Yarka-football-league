// Private, advisory checks. No edits, identity details or automatic approvals.
// The caller supplies the present players of exactly one game, grouped by the
// team they actually played for. A missing submission is never a score of zero.
(function(root,factory){
  if(typeof module==='object' && module.exports)module.exports=factory();
  else root.LeagueReportChecks=factory();
})(globalThis,function(){
  'use strict';
  const levels={ok:0,warning:1,error:2};
  const summary=()=>({level:'ok',messages:[],alerts:[],incomplete:false});
  function raise(result,level){
    if(levels[level]>levels[result.level])result.level=level;
  }
  // Only actual discrepancies enter confirmation prompts. Missing data is
  // displayed separately and never makes a player look suspicious.
  function note(result,level,message){
    raise(result,level);
    result.messages.push(message);
    result.alerts.push(message);
  }
  function incomplete(result,message){
    result.incomplete=true;
    result.messages.push(message);
  }
  const natural=n=>Number.isSafeInteger(n) && n>=0;
  const metrics=[['goals','שערים',3],['assists','בישולים',3],['saves','הצלות',6],['wins','ניצחונות',3]];
  const submitted=row=>metrics.every(([key])=>natural(row[key]));

  function checkHistory(player,row,prior){
    if(!prior || !natural(prior.n) || prior.n<5)return;
    // A spike requires both triple the average AND an absolute increase.
    // An unusually good game is a reason to review, never an impossibility.
    const spikes=metrics.filter(([key,,increase])=>{
      const mean=prior[key];
      return Number.isFinite(mean) && mean>=0 && row[key]>=Math.max(3*mean,mean+increase);
    }).map(([,label])=>label);
    if(spikes.length)note(player,'warning','גבוה מהרגיל ביחס למשחקים שאושרו בעבר · '+spikes.join(', '));
  }

  function check(rows,context={}){
    const general={...summary(),estimatedRounds:null},byTeam={},byPlayer={};
    const sides=context.team_count===4?4:3;
    const validSide=n=>Number.isInteger(n) && n>=1 && n<=sides;
    const rounds=Array.isArray(context.rounds)?context.rounds:[];
    const valid=rounds.every(r=>r && validSide(r.a) && validSide(r.b) && r.a!==r.b &&
      natural(r.ga) && natural(r.gb) && Math.max(r.ga,r.gb)<=2 &&
      (r.ga===r.gb ? r.ga<2 && (r.winner===r.a || r.winner===r.b)
        : r.winner===(r.ga>r.gb?r.a:r.b)));
    const final=context.finalized===true && valid && rounds.length>0;
    if(!final && (!valid || context.finalized))
      incomplete(general,'התוצאות אינן זמינות לאימות. ההשוואה מבוססת על הדיווחים בלבד.');
    // A round that reaches two may end immediately. A 1–0 or a draw
    // consumes all seven minutes, excluding any additional shootout time.
    const fullRounds=valid?rounds.filter(r=>Math.max(r.ga,r.gb)<2).length:0;
    let inferredFullRounds=0;
    const groups=Array.from({length:sides+1},()=>[]);
    for(const row of rows)groups[validSide(row.team_no)?row.team_no:0].push(row);
    const attendanceComplete=context.unmarked===0 && !groups[0].length;
    if(context.unmarked!==0)incomplete(general,'סימון הנוכחות טרם הושלם.');
    if(groups[0].length)incomplete(general,'יש שחקנים ללא שיוך לקבוצה.');
    let unanimous=attendanceComplete;
    for(let team=0;team<=sides;team++){
      const members=groups[team];
      if(!team && !members.length)continue;
      const reports=members.filter(submitted);
      const sum=key=>reports.length?reports.reduce((n,r)=>n+r[key],0):null;
      const officialGoals=final && team?rounds.reduce((n,r)=>n+(r.a===team?r.ga:r.b===team?r.gb:0),0):null;
      const officialWins=final && team?rounds.filter(r=>r.winner===team).length:null;
      const result=byTeam[team]={...summary(),reported:reports.length,goals:sum('goals'),assists:sum('assists'),
        officialGoals,officialWins,estimatedWins:null,maxPlayed:null,maxGoals:null,absoluteMaxGoals:null};
      const allReported=members.length>0 && reports.length===members.length;
      const complete=team && attendanceComplete && allReported;
      const wins=new Set(members.map(r=>r.wins).filter(natural));
      if(!team)incomplete(result,'יש להשלים שיוך לקבוצה.');
      else if(!allReported)incomplete(result,members.length?'חלק מהדיווחים חסרים.':'אין שחקנים שסומנו בקבוצה.');
      else if(!attendanceComplete)incomplete(result,'הנוכחות או שיוך השחקנים חלקיים.');
      if(team && wins.size>1)note(result,'warning','חברי הקבוצה דיווחו על מספר ניצחונות שונה.');
      if(team && result.incomplete)general.incomplete=true;
      if(team && (!complete || wins.size!==1))unanimous=false;
      if(team && !final && wins.size)result.estimatedWins=Math.min(...wins);
      if(team && reports.length){
        if(final && result.goals>officialGoals)
          note(result,'error','דווחו '+result.goals+' שערים מול '+officialGoals+' בתוצאות הסופיות.');
        if(final && result.goals<officialGoals && complete)
          note(result,'warning','דווחו '+result.goals+' מתוך '+officialGoals+' שערים שנרשמו.');
        const limit=final?officialGoals:complete?result.goals:null;
        if(limit!==null && result.assists>limit)
          note(result,'error','דווחו '+result.assists+' בישולים עבור '+limit+' שערים. לכל שער מותר בישול אחד.');
        // Without an independent score, the discrepancy could belong to any
        // teammate, e.g. a scorer omitted a goal. Flag only the team's totals.
        if(!final && complete && reports.some(r=>r.assists>0 && r.goals+r.assists>result.goals))
          note(result,'error','דווח על יותר בישולים משערי החברים בקבוצה. אי אפשר לבשל שער לעצמך.');
      }
      for(const row of members){
        const player=byPlayer[row.player_id]=summary();
        if(!team)incomplete(player,'חסר שיוך לקבוצה.');
        if(!submitted(row))incomplete(player,'טרם התקבל דיווח מלא.');
        else{
          checkHistory(player,row,context.history?.[row.player_id]);
          if(team && final){
            if(row.wins!==officialWins)
              note(player,'error','ניצחונות לפי התוצאות כולל הכרעות בפנדלים · '+officialWins+' מול '+row.wins+' בדיווח.');
            if(row.goals>officialGoals)
              note(player,'error','מספר השערים האישי גבוה מסך שערי הקבוצה ('+officialGoals+').');
            else if(row.goals+row.assists>officialGoals)
              note(player,'error','אפשר לבשל רק שערים של חברים. נותרו בקבוצה '+(officialGoals-row.goals)+' שערים כאלה.');
          }
        }
        raise(result,player.level);
      }
    }
    // Every round has one winner, including shootouts. Take one count per
    // side (the lowest submitted count when teammates disagree). Only treat
    // an absolute contradiction as such when every report is present and
    // every side agrees. No estimate is authoritative.
    const teams=Object.values(byTeam).filter(t=>t.estimatedWins!==null);
    if(!final && teams.length===sides){
      const games=teams.reduce((sum,t)=>sum+t.estimatedWins,0);
      general.estimatedRounds=games;
      let goals=0;
      for(let team=1;team<=sides;team++){
        const result=byTeam[team],wins=result.estimatedWins;
        // Under winner-stays, every loss except possibly the last requires
        // sitting out one round. L-1 <= N-W-L. A custom rotation may differ,
        // so this bound is advisory even with unanimous reports.
        result.maxPlayed=wins+Math.ceil((games-wins)/2);
        result.maxGoals=result.maxPlayed+wins;
        result.absoluteMaxGoals=games+wins;
        if(!result.reported)continue;
        goals+=result.goals;
        // Even if all goals came in wins, at most floor(goals/2) wins
        // could finish early. Missing goals can explain a time warning.
        if(unanimous)inferredFullRounds+=Math.max(0,wins-Math.floor(result.goals/2));
        // Even with missing scorers a team needs at least one distinct goal
        // for each assist, and a player cannot assist their own goal.
        const needed=Math.max(result.goals,result.assists,
          ...groups[team].filter(submitted).map(row=>row.goals+row.assists));
        if(result.goals>result.absoluteMaxGoals && unanimous)
          note(result,'error','גם אם הקבוצה שיחקה בכל המשחקונים, לפי הניצחונות שדווחו אפשר להבקיע עד '+result.absoluteMaxGoals+' שערים. דווחו '+result.goals+'.');
        else if(needed>result.maxGoals)
          note(result,'warning','לפי הערכת הסבב הרגיל אפשר להבקיע עד '+result.maxGoals+
            ' שערים. הדיווחים מצריכים לפחות '+needed+'.');
      }
      if(goals>3*games)
        note(general,unanimous?'error':'warning','לפי אומדן הניצחונות אפשר להבקיע עד '+(3*games)+' שערים בכל הקבוצות יחד. דווחו '+goals+'.');
    }
    const available=Math.min(...[context.duration_minutes,context.elapsed_minutes]
      .filter(n=>Number.isFinite(n) && n>=0));
    const minutes=Math.max(fullRounds,inferredFullRounds)*7;
    if(minutes>available)note(general,'warning',
      (inferredFullRounds>fullRounds?'לפי הדיווחים':'לפי התוצאות')+' נדרשות לפחות '+
      minutes+' דקות. הזמן הזמין הוא '+Math.floor(available)+' דקות.');
    return {byTeam,byPlayer,general};
  }
  return {check};
});
