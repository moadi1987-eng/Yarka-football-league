// Both manager approval paths use a fresh snapshot of the same team's reports.
// The player-facing form cannot read the manager context or approve any data.
(function(){
  'use strict';
  const fail=(code,message)=>Object.assign(new Error(message),{code});
  async function read(db,gameId){
    let timer;
    try{
      const {data,error}=await Promise.race([
        db.rpc('admin_report_context',{p_game:gameId}),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),12000);})
      ]);
      if(error || !Array.isArray(data?.rows) || !Array.isArray(data.token) ||
        data.rows.some(r=>r.game_id!==gameId) || !window.LeagueReportChecks)throw Error();
      return data;
    } catch {
      throw fail('audit','לא ניתן לבדוק את הדיווחים כעת. רעננו ונסו שוב.');
    } finally {clearTimeout(timer);}
  }
  async function prepare(db,playerId,game,stats){
    const ctx=await read(db,game.game_id);
    const row=ctx.rows.find(r=>r.player_id===playerId);
    if(!row || (row.revision??0)!==(game.report?.revision??0))
      throw fail('40001','הדיווח או הנוכחות השתנו. רעננו ובדקו שוב.');
    if(!row.team_no)throw fail('P2502','יש לשייך את השחקן לקבוצה לפני האישור.');
    const proposed=ctx.rows.map(r=>r.player_id===playerId?{...r,...stats}:r);
    const result=window.LeagueReportChecks.check(proposed,ctx);
    const reasons=[...new Set([...result.byPlayer[playerId].alerts,...result.byTeam[row.team_no].alerts,...result.general.alerts])];
    if(reasons.length && !window.confirm(['לפני אישור הדיווח של '+row.full_name,
       ...reasons.map(reason=>'• '+reason),'','הבדיקה אינה קובעת מי טעה. לאשר בכל זאת?'].join('\n')))
      throw fail('cancelled','הדיווח נשאר ללא שינוי. אפשר לבדוק ולתקן בפרופיל.');
    return {p_player:playerId,p_game:game.game_id,p_stats:stats,p_revision:row.revision??0,p_token:ctx.token};
  }
  window.LeagueReportAudit={read,prepare};
})();
