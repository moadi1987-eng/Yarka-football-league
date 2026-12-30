// The league overview and a focused match use the same paginated review flow.
(() => {
  'use strict';
  const {createElement:h,useState,useCallback,useEffect,useRef}=window.React;
  const keyOf=row=>row.game_id+'-'+row.player_id;

  async function readReviews(db,rpc,gameId,isCurrent){
    const size=500, rows=[], players=new Set(), snapshots=new Map();
    while(isCurrent()){
      const query=db.rpc(rpc);
      const request=gameId!=null && typeof query.eq==='function' ? query.eq('game_id',gameId) : query;
      const paged=typeof request.range==='function';
      const {data,error}=await (paged?request.range(rows.length,rows.length+size-1):request);
      if(error || !Array.isArray(data) || (paged && data.length>size))throw new Error('unavailable');
      for(const row of data){
        // Never combine two versions of a team or loop if the server ignores Range.
        if(players.has(keyOf(row)) ||
           (snapshots.has(row.game_id) && snapshots.get(row.game_id)!==row.snapshot))throw new Error('inconsistent');
        players.add(keyOf(row));
        snapshots.set(row.game_id,row.snapshot);
        rows.push(row);
      }
      // Always advance by raw page size even if the transport ignores filters.
      if(!paged || data.length<size)return gameId==null?rows:rows.filter(row=>row.game_id===gameId);
    }
  }

  function useManagerList(db,rpc,gameId,lineupVersion) {
    const [result,setResult]=useState(null);
    const version=useRef(0);
    const published=useRef(lineupVersion);
    const refresh=useCallback(async()=>{
      if(document.hidden)return;
      const seq=++version.current;
      const lineup=published.current;
      let timer,active=true;
      try {
        const rows=await Promise.race([readReviews(db,rpc,gameId,()=>active && seq===version.current),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('timeout')),12000);
        })]);
        if(seq===version.current)setResult({rows,lineup});
      } catch {
        if(seq===version.current)setResult({rows:false,lineup});
      } finally {active=false;clearTimeout(timer);}
    },[db,rpc,gameId]);
    useEffect(()=>{
      published.current=lineupVersion;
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
    },[refresh,lineupVersion]);
    return [result?.rows,refresh,result?.lineup!==lineupVersion];
  }

  const metrics=[['goals','שערים'],['assists','בישולים'],['saves','הצלות']];
  const teams=['ללא שיוך','קבוצה א׳','קבוצה ב׳','קבוצה ג׳','קבוצה ד׳'];
  const pending=row=>row.approved===false;
  const winCount=wins=>wins===1?'ניצחון אחד':wins+' ניצחונות';
  const date=row=>row.game_date.split('-').reverse().join('/')+' · '+row.start_time.slice(0,5);

  function byGame(rows) {
    const games=new Map();
    for(const row of rows) {
      if(!games.has(row.game_id))games.set(row.game_id,[]);
      games.get(row.game_id).push(row);
    }
    return [...games.values()].sort((a,b)=>Number(b.some(pending))-Number(a.some(pending))
      || b[0].game_date.localeCompare(a[0].game_date) || b[0].start_time.localeCompare(a[0].start_time));
  }

  const checkState=result=>result.level==='ok' && result.incomplete?'partial':result.level;
  const checkLabels={error:'סתירה בנתונים',warning:'דורש בדיקה',partial:'נתונים חלקיים',ok:'לא נמצאה סתירה'};
  function CheckNotes({result,summary=false}){
    if(!result)return null;
    const state=checkState(result);
    if(!summary && state==='ok')return null;
    return h('div',{className:'yl-check','data-level':state},
      h('strong',null,checkLabels[state]),result.messages.map((message,i)=>h('p',{key:i},message)));
  }

  function TeamLinks({groups,audit}){
    return h('nav',{className:'yl-check-links','aria-label':'מעבר לבדיקת קבוצה'},groups.map(group=>{
      const id=group[0].team_no??0;
      const level=audit.byTeam[id]?checkState(audit.byTeam[id]):'partial';
      return h('button',{key:id,type:'button',className:'yl-check','data-level':level,onClick:e=>{
        const target=e.currentTarget.closest('.yl-review-game').querySelector('[data-team="'+id+'"]');
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'start'});
      }},h('span',null,teams[id]),h('strong',null,checkLabels[level]),h('span',{'aria-hidden':true},'↓'));
    }));
  }

  function TeamReview({rows,actions,audit}) {
    const {saving,approve,assign,onPlayer}=actions;
    const {team_no,team_count,team_wins,approved_wins,conflict}=rows[0];
    const check=audit?.byTeam[team_no??0];
    const name=teams[team_no??0];
    const count=rows.filter(row=>row.wins!=null).length;
    return h('section',{className:'yl-review-team',tabIndex:-1,'aria-label':name,'data-team':team_no??0},
      h('div',{className:'yl-review-header'},h('strong',null,name),
        h('span',null,'דיווחו ',count,' מתוך ',rows.length)),
      check && team_no!=null && h('div',{className:'yl-team-check'},
        h('div',{className:'yl-check-values'},
          h('span',null,'שערים ',h('b',null,check.goals??'—')),
          h('span',null,'בישולים ',h('b',null,check.assists??'—')),
          h('span',null,'ניצחונות ',h('b',null,check.officialWins??team_wins??'—'))),
        check.officialWins!=null ? h('p',null,'בלוח המאושר · ',check.officialGoals,' שערים · ',winCount(check.officialWins))
          : check.maxGoals!=null && h('p',null,'לפי אומדן התור · עד ',check.maxPlayed,' משחקונים ועד ',check.maxGoals,' שערים'),
        h(CheckNotes,{result:check,summary:true})),
      !team_no ? h('p',{className:'yl-review-warning'},'לפני האישור יש לבחור באיזו קבוצה שיחק כל שחקן.')
        : (count>0 || approved_wins!=null) && h('div',{className:'yl-review-summary'},
          conflict && !check && h('strong',{className:'yl-review-warning'},'דיווחים שונים'),
          team_wins!=null && h('span',null,'הדיווח הנמוך ביותר ',h('b',null,team_wins)),
          h('span',null,'לדירוג של כולם ',h('b',null,approved_wins??'אין אישורים עדיין'))),
      rows.map(row=>h('article',{key:row.player_id,'data-revision':row.revision},
        h('div',{className:'yl-review-header'},
          h('div',{className:'yl-review-player'},
            pending(row)||!onPlayer?h('strong',null,h('bdi',null,row.full_name)):
              h('button',{className:'yl-review-name',type:'button',disabled:!!saving,
                'aria-label':'בדיקה בפרופיל של '+row.full_name,onClick:()=>onPlayer(row.player_id)},h('bdi',null,row.full_name)),
            h('span',{className:'yl-review-detail'},row.wins==null?'טרם דיווח':
              h(React.Fragment,null,h('b',{className:conflict?'yl-review-warning':undefined},
                'דיווח על ',winCount(row.wins)),h('span',null,row.approved?'מאושר':'ממתין לאישור'))),
            team_no!=null && approved_wins!=null && (!row.approved || row.wins!==approved_wins) &&
              h('span',{className:'yl-review-credit'},approved_wins===1?'נספר ':'נספרו ',winCount(approved_wins))),
          h('select',{disabled:!!saving,'aria-label':'קבוצה בפועל של '+row.full_name,value:team_no??'',
            onChange:e=>assign(row,Number(e.target.value))},
            !team_no&&h('option',{value:'',disabled:true},'בחירת קבוצה'),
            teams.slice(1,team_count+1).map((label,i)=>h('option',{key:i,value:i+1},label)))),
        (pending(row)||row.approved) && h('dl',null,metrics.map(([key,label])=>h('div',{key},
          h('dt',null,label),h('dd',null,row[key])))),
        row.wins!=null && h(CheckNotes,{result:audit?.byPlayer[row.player_id]}),
        pending(row) && h('div',{className:'yl-review-actions'},
          h('button',{type:'button',disabled:!!saving||!team_no,onClick:()=>approve(row)},
            saving===keyOf(row)?'מאשר…':'אישור הדיווח'),
          onPlayer&&h('button',{type:'button',disabled:!!saving,onClick:()=>onPlayer(row.player_id)},'בדיקה בפרופיל')))));
  }

  function GameReview({rows,initialOpen,actions}) {
    const [expanded,setExpanded]=useState(initialOpen);
    const [state,setState]=useState(null);
    const [attempt,retry]=useState(0);
    const gameId=rows[0].game_id;
    const source=actions.source;
    useEffect(()=>{
      if(!expanded || !window.LeagueReportAudit)return;
      let live=true;
      window.LeagueReportAudit.read(actions.db,gameId).then(context=>{
        const result=window.LeagueReportChecks.check(context.rows,context);
        if(live)setState({result,context,source});
      }).catch(()=>{if(live)setState({failed:true,source});});
      return ()=>{live=false;};
    },[expanded,gameId,actions.db,source,attempt]);
    const fresh=state?.source===source || (rows[0].snapshot && state?.context?.rows[0]?.snapshot===rows[0].snapshot);
    const audit=fresh?state.result:null;
    const current=fresh && state.context ? state.context.rows : rows;
    const count=current.filter(pending).length;
    const groups=[null,1,2,3,4].map(no=>current.filter(row=>row.team_no===no)).filter(group=>group.length);
    return h('div',{className:'yl-review-game'},
      h('button',{className:'yl-review-toggle',type:'button','aria-expanded':expanded,onClick:()=>setExpanded(!expanded)},
        h('bdi',{dir:'ltr'},date(rows[0])),h('span',null,count?count+' לאישור':'אין ממתינים'),
        h('span',{'aria-hidden':true},expanded?'⌃':'⌄')),
      expanded && window.LeagueReportAudit && h('div',{className:'yl-audit'},
        h('strong',null,'בדיקת דיווחים אוטומטית'),
        fresh && state.failed ? h('p',{role:'alert'},'לא ניתן לבדוק את הנתונים.',
          h('button',{type:'button',onClick:()=>retry(n=>n+1)},'ניסיון חוזר'))
          : !audit?h('p',{role:'status'},'בודק דיווחים…'):h(React.Fragment,null,
            h('p',null,state.context.finalized?'ההשוואה נעשית מול לוח התוצאות שאישרת.'
              :audit.general.estimatedRounds!=null?'אומדן של '+audit.general.estimatedRounds+' משחקונים לפי הדיווח הנמוך בכל קבוצה. כל ניצחון נספר פעם אחת.'
              :'כדי לאמוד את מספר המשחקונים דרוש לפחות דיווח אחד מכל קבוצה.'),
            h('p',null,'דיווח חסר אינו אפס. פער קבוצתי אינו מזהה מי טעה.'),
            h(CheckNotes,{result:audit.general}),h(TeamLinks,{groups,audit}))),
      expanded && groups.map(group=>h(TeamReview,{key:group[0].team_no??0,rows:group,actions,audit})));
  }

  // An identity change resets rows, errors and expanded groups together. A late
  // response for a previous game cannot populate the newly selected game.
  window.LeagueMatchReviews=function LeagueMatchReviews(props) {
    return h(ReviewPanel,{...props,key:props.gameId??'all'});
  };

  function ReviewPanel({db,gameId,lineupVersion,openByDefault=false,onSummary,onPlayer,onApprove,showToast}) {
    const [rows,refresh,stale]=useManagerList(db,'admin_match_win_review',gameId,lineupVersion);
    const [open,setOpen]=useState(openByDefault);
    const [saving,setSaving]=useState(null);
    const [error,setError]=useState('');
    const working=useRef(false);
    const id=window.React.useId();
    const ready=!stale && Array.isArray(rows);
    const count=ready?rows.filter(pending).length:0;
    useEffect(()=>{
      if(!onSummary)return;
      onSummary(ready?{
        gameId,present:rows.length,reported:rows.filter(row=>row.wins!=null).length,
        approved:rows.filter(row=>row.approved===true).length,pending:count,
        unassigned:rows.filter(row=>row.team_no==null).length
      }:null);
    },[onSummary,gameId,rows,ready,count]);
    async function save(key,operation,success){
      if(working.current)return;
      working.current=true;
      setSaving(key);setError('');
      try {
        await operation();
        showToast(success);
        onApprove();
      } catch(e) {
        const message=['audit','cancelled'].includes(e.code)?e.message:e.code==='40001'?
          (key==='assign'?'הנוכחות או הדיווחים השתנו. יש לבדוק שוב את שיוך השחקן.':'הדיווח השתנה. יש לבדוק את הנתונים החדשים לפני האישור.'):
          e.code==='P2502'?'יש לשייך את השחקן לקבוצה לפני האישור.':
          e.code==='22023'?'בדקו את הנוכחות ואת פרטי המשחק.':
          e.code==='42501'?'אין הרשאה לעדכון הזה.':'לא התקבל אישור לשמירה. בדקו את הדיווחים ונסו שוב.';
        setError(message);
        showToast(message);
      } finally {
        await refresh();
        working.current=false;
        setSaving(null);
      }
    }
    function approve(row){
      // The server derives the team minimum. Keep the player's own report intact.
      const {goals,assists,saves,wins}=row;
      return save(keyOf(row),()=>window.LeagueSaveReport(db,{p_player:row.player_id,p_access:null,p_admin:true},
        {game_id:row.game_id,report:row},{goals,assists,saves,wins}),'הדיווח של '+row.full_name+' אושר');
    }
    function assign(row,team){
      if(!team || team>row.team_count || team===row.team_no || working.current)return;
      if(!window.confirm('לשייך את '+row.full_name+' ל'+teams[team]+' במשחק בתאריך '+date(row)+'?'+
        (row.approved?'\nהדיווח של השחקן ידרוש אישור מחדש.':'')))return;
      return save('assign',async()=>{
        let timer;
        try {
          const {data,error}=await Promise.race([
            db.rpc('admin_set_played_team',{p_game:row.game_id,p_player:row.player_id,p_team:team,p_snapshot:row.snapshot}),
            new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error()),15000);})
          ]);
          if(error)throw error;
          if(data!==true)throw new Error();
        } finally {clearTimeout(timer);}
      },row.full_name+' שויך ל'+teams[team]);
    }
    return h('section',{className:'yl-reviews',dir:'rtl','aria-label':'בדיקת דיווחים'},
      h('button',{type:'button',className:'yl-review-toggle','aria-expanded':open,'aria-controls':id,
        onClick:()=>{if(!open)refresh();setOpen(!open);}},
        h('svg',{viewBox:'0 0 24 24',width:21,height:21,stroke:'currentColor',strokeWidth:1.8,fill:'none',
          strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
          h('path',{d:'M8 5H5v16h14V5h-3M9 3h6v4H9zM8.5 14l2.5 2.5 5-6'})),
        'דיווחי משחק לאישור',
        h('span',{className:'yl-count'},ready?count:rows===false?'!':'…'),
        h('span',{'aria-hidden':true},open?'⌃':'⌄')),
      h('div',{id,hidden:!open,className:'yl-review-body'},
        h('div',{className:'yl-review-info'},
          h('span',null,ready?(rows.length?'כל מי שהגיע ושויך לקבוצה מקבל את מספר הניצחונות הנמוך שאושר בה, גם בלי דיווח אישי. לוח תוצאות סופי גובר על הדיווחים.':'אין דיווחים שממתינים לאישור.')
            :rows===false?'טעינת הדיווחים נכשלה.':'טוען דיווחים…'),
          h('button',{type:'button',disabled:!!saving,onClick:refresh},'רענון')),
        error&&h('p',{role:'alert'},error),
        // Keep the expanded matches while withholding the old teams until the
        // server returns actual assignments, including manual overrides.
        h('div',{hidden:stale},Array.isArray(rows)&&open&&byGame(rows).map((game,i)=>h(GameReview,{key:game[0].game_id,rows:game,
          initialOpen:i===0,actions:{saving,approve,assign,onPlayer,db,source:rows}})))));
  }
})();
