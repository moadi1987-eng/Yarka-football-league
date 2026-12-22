// A single read per manager view, independent of the number of game cards.
(() => {
  'use strict';
  const {createElement:h,useState,useCallback,useEffect,useRef,useMemo}=window.React;

  function useManagerList(db,rpc,scope) {
    const [result,setResult]=useState(null);
    const version=useRef(0);
    const refresh=useCallback(async()=>{
      if(!scope || document.hidden)return;
      const seq=++version.current;
      let timer;
      try {
        const {data,error}=await Promise.race([db.rpc(rpc),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('timeout')),12000);
        })]);
        if(error || !Array.isArray(data))throw new Error('unavailable');
        if(seq===version.current)setResult({scope,rows:data});
      } catch {
        if(seq===version.current)setResult({scope,rows:false});
      } finally {clearTimeout(timer);}
    },[db,rpc,scope]);
    useEffect(()=>{
      if(!scope){setResult(null);return;}
      refresh();
      const timer=setInterval(refresh,45000);
      window.addEventListener('focus',refresh);
      window.addEventListener('online',refresh);
      document.addEventListener('visibilitychange',refresh);
      return ()=>{
        version.current++;
        clearInterval(timer);
        window.removeEventListener('focus',refresh);
        window.removeEventListener('online',refresh);
        document.removeEventListener('visibilitychange',refresh);
      };
    },[refresh,scope]);
    return [scope&&result?.scope===scope?result.rows:null,refresh];
  }

  window.useLeagueTeamPeers=function useLeagueTeamPeers(db,manager) {
    const [rows]=useManagerList(db,'admin_team_peer_averages',manager);
    return useMemo(()=>{
      if(!rows)return rows;
      const map=new Map();
      for(const row of rows) {
        const value=row.peer_average;
        if(!row.player_id || map.has(row.player_id) ||
           (value!==null && (!Number.isFinite(value) || value<1 || value>5)))return false;
        map.set(row.player_id,value);
      }
      return map;
    },[rows]);
  };

  const metrics=[['goals','שערים'],['assists','בישולים'],['saves','הצלות'],['wins','ניצחונות']];
  const keyOf=row=>row.game_id+'-'+row.player_id;
  const date=row=>row.game_date.split('-').reverse().join('/')+' · '+row.start_time.slice(0,5);

  window.LeagueMatchReviews=function LeagueMatchReviews({db,onPlayer,onApprove,showToast}) {
    const [rows,refresh]=useManagerList(db,'admin_pending_match_reports',true);
    const [open,setOpen]=useState(false);
    const [saving,setSaving]=useState(null);
    const [error,setError]=useState('');
    const working=useRef(false);
    const id=window.React.useId();
    const ready=Array.isArray(rows);
    async function approve(row){
      if(working.current)return;
      working.current=true;
      setSaving(keyOf(row));setError('');
      try {
        const stats=Object.fromEntries(metrics.map(([key])=>[key,row[key]]));
        await window.LeagueSaveReport(db,{p_player:row.player_id,p_access:null,p_admin:true},
          {game_id:row.game_id,report:row},stats);
        showToast('הדיווח של '+row.full_name+' אושר');
        onApprove();
      } catch(e) {
        setError(e.message);
      } finally {
        await refresh();
        working.current=false;
        setSaving(null);
      }
    }
    return h('section',{className:'yl-reviews',dir:'rtl','aria-label':'בדיקת דיווחים'},
      h('button',{type:'button',className:'yl-review-toggle','aria-expanded':open,'aria-controls':id,
        onClick:()=>{if(!open)refresh();setOpen(!open);}},
        h('svg',{viewBox:'0 0 24 24',width:21,height:21,stroke:'currentColor',strokeWidth:1.8,fill:'none',
          strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
          h('path',{d:'M8 5H5v16h14V5h-3M9 3h6v4H9zM8.5 14l2.5 2.5 5-6'})),
        'דיווחי משחק לאישור',
        h('span',{className:'yl-count'},ready?rows.length:rows===false?'!':'…'),
        h('span',{'aria-hidden':true},open?'⌃':'⌄')),
      h('div',{id,hidden:!open,className:'yl-review-body'},
        h('div',{className:'yl-review-info'},
          h('span',null,ready?(rows.length?'רק דיווחים שאישרת ישפיעו על הדירוג.':'אין דיווחים שממתינים לאישור.')
            :rows===false?'טעינת הדיווחים נכשלה.':'טוען דיווחים…'),
          h('button',{type:'button',disabled:!!saving,onClick:refresh},'רענון')),
        error&&h('p',{role:'alert'},error),
        ready&&rows.map(row=>h('article',{key:keyOf(row),'data-revision':row.revision},
          h('div',{className:'yl-review-header'},h('strong',null,row.full_name),h('bdi',{dir:'ltr'},date(row))),
          h('dl',null,metrics.map(([key,label])=>h('div',{key},h('dt',null,label),h('dd',null,row[key])))),
          h('div',{className:'yl-review-actions'},
            h('button',{type:'button',disabled:!!saving,onClick:()=>approve(row)},
              saving===keyOf(row)?'מאשר…':'אישור הדיווח'),
            h('button',{type:'button',disabled:!!saving,onClick:()=>onPlayer(row.player_id)},'בדיקה בפרופיל'))))));
  };
})();
