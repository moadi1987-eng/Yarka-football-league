// Per-fixture manager scoreboard. The server owns the queue and the revision.
// The optional seven-minute timer is local and never submits a score.
(function(){
  'use strict';
  const {createElement:h,useState,useRef,useEffect}=window.React;
  const labels=['','קבוצה א׳','קבוצה ב׳','קבוצה ג׳','קבוצה ד׳'];
  const team=n=>h('b',{'data-side':n},labels[n]);
  const score=(a,b)=>h('bdi',{dir:'ltr'},a+'–'+b);
  const note=text=>h('p',{className:'yrb-note'},text);
  const button=(label,click,disabled=false,extra={})=>
    h('button',{type:'button',onClick:click,disabled,...extra},label);

  function Timer({gameId,revision,busy}){
    const key='yarka.round.clock.'+gameId;
    const [end,setEnd]=useState(()=>{
      try {
        const saved=JSON.parse(localStorage.getItem(key));
        if(saved?.revision===revision && Number.isFinite(saved.end))return saved.end;
      } catch {} // Private browsing may disallow device storage.
      return null;
    });
    const [now,setNow]=useState(Date.now);
    const running=end!==null && now<end;
    useEffect(()=>{
      if(!running)return;
      const tick=()=>setNow(Date.now());
      const id=setInterval(tick,500);
      document.addEventListener('visibilitychange',tick);
      return ()=>{clearInterval(id);document.removeEventListener('visibilitychange',tick);};
    },[running]);
    function change(){
      const next=end===null ? Date.now()+420000 : null;
      try {
        if(next===null)localStorage.removeItem(key);
        else localStorage.setItem(key,JSON.stringify({revision,end:next}));
      } catch {}
      setNow(Date.now());
      setEnd(next);
    }
    const left=end===null?420:Math.max(0,Math.ceil((end-now)/1000));
    return h('div',{className:'yrb-clock'},
      h('bdi',{role:'timer',dir:'ltr'},[Math.floor(left/60),left%60].map(n=>String(n).padStart(2,'0')).join(':')),
      button(end===null?'הפעלת שעון':'איפוס שעון',change,busy),
      !left && h('strong',{role:'status'},'הזמן הסתיים · יש לבחור תוצאה'));
  }

  function Order({queue,locked,busy,save,cancel}){
    const [draft,setDraft]=useState(queue);
    function swap(i,n){
      const updated=draft.slice(),source=draft.indexOf(n);
      updated[source]=draft[i];
      updated[i]=n;
      setDraft(updated);
    }
    return h('div',{className:'yrb-order'},
      note(locked?'המנצחת נשארת. אפשר לבחור מי תיכנס מולה.':'שתי הקבוצות הראשונות ישחקו זו מול זו.'),
      draft.map((n,i)=>h('label',{key:i},['ראשונה','שנייה','באה בתור','אחרונה בתור'][i],
        locked && i===0 ? team(n) : h('select',{value:n,disabled:busy,onChange:e=>swap(i,Number(e.target.value))},
          queue.slice(locked?1:0).map(v=>h('option',{key:v,value:v},labels[v]))))),
      h('div',{className:'yrb-grid'},
        button('שמירת הסדר',()=>save('order',{queue:draft}),busy||draft.every((n,i)=>n===queue[i]),{className:'yrb-primary'}),
        button('ביטול',cancel,busy)));
  }

  function Scoring({data,busy,save}){
    const [tie,setTie]=useState(null);
    const [editing,setEditing]=useState(false);
    const [a,b,...waiting]=data.queue;
    const record=(winner,x,y)=>save('add',{a,b,winner,ga:winner===a?x:y,gb:winner===a?y:x});
    if(editing)return h(Order,{queue:data.queue,locked:!!data.rounds.length,busy,save,cancel:()=>setEditing(false)});
    if(tie!==null)return h('div',{className:'yrb-tie'},
      h('strong',null,'תיקו ',score(tie,tie),' · מי ניצחה בפנדלים?'),
      note('ההכרעה מוסיפה ניצחון בלבד. בעיטות ההכרעה לא נספרות כשערים.'),
      h('div',{className:'yrb-grid'},[a,b].map(n=>button(team(n),()=>record(n,tie,tie),busy,
        {key:n,'aria-label':labels[n]+' בפנדלים','data-side':n}))),
      button('חזרה לבחירת תוצאה',()=>setTie(null),busy,{className:'yrb-link'}));
    return h('div',null,
      note('בחרו תוצאה מתחת למנצחת. לחיצה שומרת ומעבירה למשחקון הבא.'),
      h('div',{className:'yrb-grid'},[a,b].map(n=>
        h('div',{key:n,className:'yrb-side','data-side':n},
          team(n),
          [[2,0],[2,1],[1,0]].map(([x,y])=>button(score(x,y),e=>{
            if(e.detail<=1)record(n,x,y);
          },busy,{key:x+'-'+y,'aria-label':labels[n]+' מנצחת '+x+'–'+y}))))),
      h('div',{className:'yrb-grid yrb-draws'},[0,1].map(n=>button(
        h('span',null,'תיקו ',score(n,n)),()=>setTie(n),busy,{key:n,'aria-label':'תיקו '+n+'–'+n}))),
      h('div',{className:'yrb-line'},
        h('span',null,'בתור · ',waiting.map((n,i)=>h('span',{key:n},i?' ואז ':'',team(n)))),
        button('שינוי הסדר',()=>setEditing(true),busy,{className:'yrb-link'})));
  }

  function Result({round}){
    const {a,b,ga,gb,winner}=round;
    const first=winner===a;
    const loser=first?b:a;
    if(ga===gb)return h('span',null,'תיקו ',score(ga,gb),' · ',team(winner),' גברה בפנדלים על ',team(loser));
    return h('span',null,team(winner),' ניצחה את ',team(loser),' ',score(first?ga:gb,first?gb:ga));
  }

  function Standings({data}){
    const rows=Array.from({length:data.team_count},(_,i)=>({n:i+1,played:0,wins:0,goals:0}));
    for(const {a,b,ga,gb,winner} of data.rounds){
      rows[a-1].played++;rows[b-1].played++;
      rows[a-1].goals+=ga;rows[b-1].goals+=gb;
      rows[winner-1].wins++;
    }
    return h('table',{className:'yrb-standings','aria-label':'סיכום תוצאות לפי קבוצה'},
      h('thead',null,h('tr',null,['קבוצה','משחקונים','ניצחונות','שערים'].map(v=>h('th',{key:v,scope:'col'},v)))),
      h('tbody',null,rows.map(r=>h('tr',{key:r.n,'data-side':r.n},
        h('th',{scope:'row'},team(r.n)),h('td',null,r.played),h('td',null,r.wins),h('td',null,r.goals)))));
  }

  function valid(data){
    if(!data || !Number.isInteger(data.revision) || ![3,4].includes(data.team_count) ||
        !Array.isArray(data.queue) || !Array.isArray(data.rounds) || data.queue.length!==data.team_count ||
        new Set(data.queue).size!==data.team_count ||
        ![data.finalized,data.started,data.ended].every(v=>typeof v==='boolean'))return false;
    const side=n=>Number.isInteger(n) && n>=1 && n<=data.team_count;
    const goals=n=>Number.isInteger(n) && n>=0 && n<=2;
    return data.queue.every(side) && data.rounds.every(r=>r && side(r.a) && side(r.b) && r.a!==r.b &&
      goals(r.ga) && goals(r.gb) && (r.ga!==r.gb ? r.winner===(r.ga>r.gb?r.a:r.b)
        : r.ga!==2 && [r.a,r.b].includes(r.winner)));
  }

  function Board({game,db,now=Date.now(),onChanged}){
    const [data,setData]=useState(null);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [notice,setNotice]=useState('');
    const lock=useRef(false);
    const alive=useRef(true);
    const id=game.id;
    const phase=now<window.LeagueTime.starts(game)?0:now<window.LeagueTime.ends(game)?1:2;

    async function request(action,payload=null){
      if(lock.current)return;
      lock.current=true;
      setBusy(true);
      setError('');
      setNotice('');
      let timer;
      try {
        const rpc=action ? db.rpc('admin_update_rounds',{p_game:id,p_revision:data.revision,p_action:action,p_round:payload})
          : db.rpc('admin_rounds',{p_game:id});
        const {data:next,error:failure}=await Promise.race([
          rpc,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),15000);})
        ]);
        if(failure || !valid(next))throw failure;
        if(!alive.current)return;
        setData(next);
        if(action){
          setNotice(({undo:'התוצאה האחרונה בוטלה',order:'הסדר נשמר',finalize:'התוצאות אושרו',reopen:'התוצאות פתוחות לתיקון'})[action]||'');
          onChanged?.();
        }
      } catch(e){
        if(alive.current){
          // A lost response might already have committed. Require a fresh read
          // before accepting another result, never repeat an uncertain write.
          setData(null);
          setError(e?.code==='40001'?'הלוח השתנה במכשיר אחר. יש לרענן ולבדוק את התוצאה האחרונה.':
            e?.code==='42501'?'אין הרשאה לניהול התוצאות.':
            action?'לא ניתן לאמת את השמירה. רעננו ובדקו את הלוח לפני ניסיון נוסף.':'טעינת התוצאות נכשלה.');
        }
      } finally {
        clearTimeout(timer);
        lock.current=false;
        if(alive.current)setBusy(false);
      }
    }
    useEffect(()=>{
      alive.current=true;
      return ()=>{alive.current=false;};
    },[]);
    useEffect(()=>{request();},[phase]);
    const count=data?.rounds.length;
    const last=data?.rounds[count-1];
    function confirmAction(action,message){
      if(!busy && window.confirm(message))request(action);
    }
    return h('section',{className:'yrb',dir:'rtl','aria-label':'ניהול תוצאות','aria-busy':busy},
      h('div',{className:'yrb-line'},
        h('h3',null,data?.finalized?'תוצאות מאושרות':data?.started?'משחקון '+(count+1):'ניהול תוצאות'),
        button('רענון הלוח',()=>request(),busy,{className:'yrb-link'})),
      error && h('p',{role:'alert'},error),
      !data && !error && note('טוען תוצאות…'),
      notice && h('p',{role:'status'},notice),
      data && !data.started && note('אפשר לשמור תוצאות משריקת הפתיחה.'),
      data && data.started && !data.finalized && h(window.React.Fragment,null,
        !data.ended && h(Timer,{key:data.revision,gameId:id,revision:data.revision,busy}),
        h(Scoring,{key:'pair'+data.revision,data,busy,save:request})),
      last && h('div',{className:'yrb-last'},
        h('div',{role:'status'},'משחקון ',count,' · ',h(Result,{round:last})),
        !data.finalized && button('ביטול תוצאה אחרונה',()=>confirmAction('undo','לבטל את התוצאה של משחקון '+count+' ולהחזיר את התור הקודם?'),busy,
          {className:'yrb-link'})),
      data && h(Standings,{data}),
      last && h('details',{className:'yrb-log'},
        h('summary',null,'היסטוריית משחקונים ('+count+')'),
        data.rounds.slice().reverse().map((r,i)=>h('div',{key:count-i},count-i,' · ',h(Result,{round:r})))),
      data?.started && (data.finalized ?
        h(window.React.Fragment,null,
          note('הניצחונות נקבעים לפי התוצאות שאישרת.'),
          button('פתיחה לתיקון',()=>confirmAction('reopen','לפתוח את התוצאות לתיקון? עד לאישור מחדש הניצחונות יחושבו לפי דיווחי השחקנים שאושרו.'),busy)) :
        data.ended && last ?
          h(window.React.Fragment,null,
            note('אשרו רק לאחר שכל המשחקונים הוזנו, כולל ההכרעות בפנדלים.'),
            button('אישור כל התוצאות',()=>confirmAction('finalize','לאשר את כל התוצאות? הניצחונות בלוח יחולו על כל מי שהגיע ושויך לקבוצה, במקום מספר הניצחונות שדיווחו השחקנים.'),busy,
              {className:'yrb-primary'})) :
          note('משחקים עד שני שערים או שבע דקות. אפשר לאשר את הלוח המלא אחרי סיום המשחק.')));
  }

  window.LeagueRoundBoard=function LeagueRoundBoard(props){
    const game=props.game;
    if(!game?.id || game.cancelled || game.series_paused)return null;
    return h(Board,{...props,key:game.id});
  };
})();
