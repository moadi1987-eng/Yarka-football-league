// The inbox is derived from current match data. Reading or opening a task
// cannot complete it, change attendance or send a message.
(function(){
  'use strict';
  const {createElement:h,useState,useEffect,useRef}=window.React;
  const date=g=>window.LeagueTime.day(g.game_date)+' '+g.game_date.slice(8)+'/'+g.game_date.slice(5,7);
  const clock=value=>new Intl.DateTimeFormat('he-IL',{timeZone:'Asia/Jerusalem',day:'numeric',month:'numeric',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));

  function useTasks(db,gameId,revision){
    const [state,setState]=useState(null);
    const [attempt,retry]=useState(0);
    useEffect(()=>{
      let live=true,busy=false,timer;
      async function load(){
        if (document.hidden || busy) return;
        busy=true;
        try {
          const {data,error}=await Promise.race([
            db.rpc('admin_match_tasks',{p_game:gameId}),
            new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),12000);})
          ]);
          if (error || !Array.isArray(data?.matches)) throw error;
          if (live) setState({gameId,data});
        } catch {
          if(live) setState({gameId,error:true});
        } finally {clearTimeout(timer);busy=false;}
      }
      load();
      const id=setInterval(load,60000);
      window.addEventListener('focus',load);
      window.addEventListener('online',load);
      document.addEventListener('visibilitychange',load);
      return ()=>{
        live=false;
        clearTimeout(timer);
        clearInterval(id);
        window.removeEventListener('focus',load);
        window.removeEventListener('online',load);
        document.removeEventListener('visibilitychange',load);
      };
    },[db,gameId,revision,attempt]);
    function saved(task,done){
      // Apply the server acknowledgement only to the version that was clicked.
      setState(previous=>{
        if(!previous?.data?.tasks)return previous;
        const tasks=previous.data.tasks.map(t=>t.game_id===task.game_id && t.kind===task.kind &&
          t.version===task.version?{...t,done}:t);
        return {...previous,data:{...previous.data,tasks}};
      });
      retry(n=>n+1);
    }
    return [state?.gameId===gameId ? state : null,()=>retry(n=>n+1),saved];
  }

  function progress(g){
    // A closed report window with zero submissions needs no invented scores.
    const marked=g.started && !g.unmarked;
    const assigned=g.drawn || (marked && !g.unassigned);
    const reviewed=g.expired && marked && !g.unassigned && !g.pending && !g.results_pending;
    const steps=[
      ['signup','פתיחת ההרשמה',g.opened],
      ['signup','סגירת ההרשמה',g.closed],
      [g.started?'reports':'lineup','חלוקה לקבוצות או שיוך בפועל',assigned],
      ['attendance','סימון נוכחות בסגל',marked],
      ['reports','סיום חלון הדיווח ואישור הדיווחים',reviewed]
    ];
    return {steps,percent:20*steps.filter(s=>s[2]).length};
  }

  function tasks(g){
    const rows=[];
    if(!g.started){
      if(g.confirmations)rows.push(['confirmations','roster','ממתינים לאישור מהספסל',g.confirmations]);
      if(!g.drawn && g.roster>=g.sides && (g.closed || g.roster>=g.capacity))
        rows.push(['lineup','lineup','הסגל מוכן לחלוקה לקבוצות',1]);
    } else {
      if(g.unmarked)rows.push(['unmarked','attendance','נוכחות שטרם סומנה',g.unmarked]);
      if(g.unassigned)rows.push(['unassigned','reports','שחקנים ללא שיוך לקבוצה',g.unassigned]);
      if(g.pending)rows.push(['pending','reports','דיווחים לאישור',g.pending]);
      if(g.ended && g.results_pending)rows.push(['results_pending','reports','לוח תוצאות שטרם אושר',1]);
    }
    return rows;
  }

  function Bar({percent}){
    return h('progress',{'aria-label':'השלמת ניהול המשחק',max:100,value:percent});
  }
  function Retry({retry}){
    return h('div',{role:'alert',className:'yt-error'},'טעינת המשימות נכשלה. ',
      h('button',{type:'button',onClick:retry},'ניסיון חוזר'));
  }
  function BackupStatus({db}){
    const [status,setStatus]=useState(null);
    useEffect(()=>{
      let live=true;
      async function check(){
        try{
          const {data,error}=await db.rpc('admin_snapshot_status');
          if(live)setStatus(!error && data?.latest ? data : false);
        }catch{if(live)setStatus(false);}
      }
      check();
      return ()=>{live=false;};
    },[db]);
    if(status===null)return null;
    return h('p',{className:status?.fresh?'yt-backup':'yt-error'},
      status?'גיבוי נתוני הליגה ב־'+clock(status.latest)+(status.fresh?'':' · נדרשת בדיקה'):'לא ניתן לוודא את הגיבוי האחרון');
  }

  window.LeagueTaskCenter=function LeagueTaskCenter({db,revision,onManage,onRequest}){
    const [open,toggle]=window.LeagueResume.useState('admin.tasks',false);
    const [state,retry,saved]=useTasks(db,null,revision);
    const [saving,setSaving]=useState(null);
    const [notice,setNotice]=useState(null);
    const lock=useRef(false);
    async function change(task){
      if(lock.current)return;
      lock.current=true;
      setNotice(null);
      setSaving(task);
      const done=!task.done;
      let timer;
      try{
        const {data,error}=await Promise.race([
          db.rpc('admin_set_task_done',{p_game:task.game_id,p_kind:task.kind,p_version:task.version,p_done:done}),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),12000);})
        ]);
        if(error || data!==true)throw error;
        saved(task,done);
        setNotice({text:done?'המשימה עברה למשימות שהסתיימו.':'המשימה חזרה לרשימה הפתוחה.'});
      }catch(e){
        setNotice({error:true,text:e?.code==='40001'?'פרטי המשימה השתנו. בדקו את הרשימה המעודכנת.':
          'לא התקבל אישור לשינוי. בדקו את הרשימה ונסו שוב.'});
        retry();
      }finally{
        clearTimeout(timer);
        lock.current=false;
        setSaving(null);
      }
    }
    const data=state?.data;
    const labels={member:'בקשות משתמשים לאישור',booking:'שריוני מגרש לאישור',player:'שחקנים חדשים לאישור'};
    const entries=new Map((data?.tasks || []).map(t=>[t.game_id+'/'+t.kind,t]));
    function item(gameId,kind,label,count,onClick){
      const task=entries.get(gameId+'/'+kind);
      return {kind,label,count,onClick,task,done:task?.done===true};
    }
    const groups=[
      {rows:(data?.requests || []).map(r=>item(null,r.kind,labels[r.kind],r.total,
        ()=>onRequest({kind:r.kind,target_id:r.target})))},
      ...(data?.matches || []).map(g=>({g,rows:tasks(g).map(([kind,pane,label,count])=>
        item(g.id,kind,label,count,()=>onManage(g.id,pane)))}))
    ];
    const all=groups.flatMap(group=>group.rows);
    const finished=all.filter(r=>r.done).length;
    const total=all.length-finished;
    function renderRow({kind,label,count,onClick,task,done}){
      const busy=saving && saving.kind===kind && saving.game_id===task?.game_id;
      return h('div',{key:kind,className:'yt-item','data-kind':kind,role:'group','aria-label':label},
        h('button',{type:'button',className:'yt-action',onClick},
          h('span',null,label),h('b',null,count),h('span',{'aria-hidden':true},'←')),
        task?.version && h('button',{type:'button',className:'yt-finish',disabled:!!saving,
          'aria-label':busy?'שומר':done?'פתיחה מחדש':'סיום משימה',
          onClick:()=>change(task)},busy?'שומר…':done?'פתיחה מחדש':'סיום משימה'));
    }
    function renderGroups(done){
      return groups.map(({g,rows})=>{
        const items=rows.filter(r=>r.done===done);
        if(!items.length)return null;
        if(!g)return h(window.React.Fragment,{key:'requests'},items.map(renderRow));
        const status=progress(g);
        return h('section',{key:g.id,className:'yt-set'},
          h('h3',null,h('span',null,date(g),' · ',h('bdi',{dir:'ltr'},g.start_time.slice(0,5)),g.field?' · '+g.field:''),
            !done && h('bdi',{dir:'ltr'},status.percent+'%')),
          !done && h(Bar,status),items.map(renderRow));
      });
    }
    return h('section',{className:'yt-center'},
      h('h2',null,h('button',{type:'button',className:'yfa-section-toggle','aria-expanded':open,
        'aria-controls':'yt-queue',onClick:()=>toggle(!open)},
        h('span',null,'מרכז המשימות'),
        h('span',{className:total || state?.error?'yt-count':'yt-clear'},state?.error?'נדרשת בדיקה':!data?'טוען…':
          total===1?'משימה אחת':total?total+' משימות':finished?'אין משימות פתוחות':'הכול טופל'),
        h('span',{'aria-hidden':true},open?'⌃':'⌄'))),
      h('div',{hidden:!open,id:'yt-queue'},open && h('div',{className:'yt-tasks'},
        state?.error?h(Retry,{retry}):!data?h('p',{role:'status'},'טוען משימות…'):h(window.React.Fragment,null,
          all.length>0 && entries.size>0 && h('p',{className:'yt-help'},
            'הסימון אישי וחל על כל השורה. אישור בקשות ודיווחים נעשה בנפרד. אחוז ההשלמה של המשחק נשאר ללא שינוי.'),
          notice && h('p',{className:notice.error?'yt-error':'yt-saved',role:notice.error?'alert':'status'},notice.text),
          !total && h('p',null,'אין משימות פתוחות כרגע.'),
          renderGroups(false),
          finished>0 && h('details',{className:'yt-completed'},
            h('summary',null,'משימות שהסתיימו ('+finished+')'),renderGroups(true))),
        h('div',{className:'yt-foot'},h(BackupStatus,{db}),
          h('button',{type:'button',onClick:()=>{setNotice(null);retry();}},'רענון משימות')))));
  };

  window.LeagueGameProgress=function LeagueGameProgress({db,gameId,revision,game,reviews,onPane}){
    const refreshKey=[revision,game.status,game.game_date,game.start_time,game.end_time,game.opens_at,
      !!game.teams,reviews?.pending,reviews?.present,reviews?.unassigned].join('/');
    const [state,retry]=useTasks(db,gameId,refreshKey);
    if(state?.error)return h(Retry,{retry});
    const g=state?.data.matches.find(m=>m.id===gameId);
    if(!g)return null;
    const {steps,percent}=progress(g);
    return h('details',{className:'yt-progress'},
      h('summary',null,h('span',null,'השלמת ניהול המשחק'),h('bdi',{dir:'ltr'},percent+'%'),h(Bar,{percent})),
      h('p',null,'כל שלב שווה 20%. לחיצה על שלב פותחת את לשונית הניהול שלו.'),
      steps.map(([pane,label,done])=>h('button',{key:label,type:'button',onClick:()=>onPane(pane)},
        h('span',{'aria-label':done?'הושלם':'טרם הושלם',className:done?'yt-done':''},done?'✓':'○'),label)),
      g.started && !g.expired && h('p',null,'אפשר לדווח עד ',clock(g.deadline),' לפי שעון ישראל.'),
      g.unassigned>0 && h('p',null,'שחקנים לשיוך לקבוצה · ',g.unassigned),
      g.pending>0 && h('p',null,'דיווחים לאישור · ',g.pending),
      g.results_pending && h('p',null,'לוח התוצאות הידני עדיין בטיוטה.'),
      h('button',{type:'button',onClick:retry},'רענון התקדמות'));
  };
})();
