// Club administration is separate from the selected club's match management.
// Public links invite players. Manager devices are approved inside the app.
(function(){
  'use strict';
  const {createElement:h,useState,useEffect,useRef}=window.React;
  const logos=['⚽','🏆','🦁','🐯','🦅','🐺','🔥','⭐','🏟️','👟'];
  const colors=['#bbf76a','#52e8c1','#75cdff','#c3aaff','#ff9cbd','#ffac6a','#ffd459'];
  const clock=new Intl.DateTimeFormat('he-IL',{timeZone:'Asia/Jerusalem',day:'numeric',month:'numeric',
    year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const date=value=>clock.format(new Date(value));
  const actionNames={
    'clubs.insert':'יצירת קבוצה','clubs.update':'עריכת פרטי הקבוצה',
    'clubs.freeze':'הקפאת הקבוצה','clubs.unfreeze':'הפעלת הקבוצה מחדש',
    'club_managers.insert':'מינוי מנהל','club_managers.delete':'הסרת מנהל',
    'club_manager_invites.insert':'פתיחת הזמנה לניהול','club_manager_invites.delete':'סיום הזמנה לניהול'
  };
  const categories={games:'משחקים',members:'משתמשים',players:'שחקנים',registrations:'שריונים',
    club_field_requests:'בקשות למגרש',league_series:'משחקים קבועים',game_signups:'הרשמה למשחק',
    app_settings:'הגדרות',league_attendance:'נוכחות',admin_player_ratings:'דירוג מנהל',
    league_match_reports:'דיווחי משחק',league_rounds:'סבבים',league_task_completions:'מרכז המשימות'};
  function describe(action){
    const [table,op]=action.split('.');
    return actionNames[action] || (categories[table]||'ניהול')+' · '+
      ({insert:'הוספה',update:'עדכון',delete:'הסרה'}[op]||'שינוי');
  }
  function errorText(error){
    return ({
      42501:'אין לך הרשאה לפעולה הזו. יש לרענן את הדף.',
      23505:'כבר קיים מינוי. יש לרענן את הרשימה.',
      40001:'הנתונים השתנו. יש לרענן את הרשימה לפני ניסיון נוסף.',
      '22023':'יש לבדוק את פרטי הקבוצה או השחקן.'
    })[error?.code]||'לא התקבל אישור מהשרת. יש לרענן את הרשימה ולבדוק אם השינוי נשמר.';
  }
  function button(text,onClick,kind='',props={}){
    return h('button',{type:'button',className:'ycl-btn '+kind,onClick,...props},text);
  }
  function request(db,name,args){
    const query=db.rpc(name,args);
    return query.abortSignal&&window.AbortSignal?.timeout?query.abortSignal(AbortSignal.timeout(18000)):query;
  }
  function link(club){
    return window.location.origin+'/?club='+club.id;
  }
  function stats(clubs){
    const columns=[['players','שחקנים מאושרים'],['games','משחקים'],['requests','בקשות למגרש בהמתנה']];
    return h('dl',{className:'ycl-stats'},columns.map(([field,label])=>
      h('div',{key:field},h('dt',null,label),h('dd',null,clubs.reduce((n,c)=>n+c[field],0)))));
  }

  function Share({club,showToast}){
    const url=link(club);
    const field=useRef();
    const text=club.logo+' הצטרפו ל'+club.name+' בירכא ליג!\nבחרו ״הרשמה לליגה״ והזינו את מספר הטלפון שלכם ⚽';
    async function copy(){
      try{await navigator.clipboard.writeText(url);showToast('הקישור הועתק');}
      catch{field.current?.focus();field.current?.select();showToast('אפשר להעתיק את הקישור המסומן');}
    }
    return h('div',{className:'ycl-share'},
      h('input',{ref:field,type:'text',dir:'ltr',readOnly:true,value:url,onFocus:e=>e.target.select(),
        'aria-label':'קישור להצטרפות שחקנים'}),
      h('div',{className:'ycl-row'},
        button('העתקת קישור',copy),
        h('a',{className:'ycl-btn ycl-whatsapp',href:'https://api.whatsapp.com/send?text='+encodeURIComponent(text+'\n'+url),
          target:'_blank',rel:'noopener noreferrer'},'שיתוף בוואטסאפ')));
  }

  function ClubForm({club,run,cancel}){
    const [name,setName]=useState(club?.name||'');
    const [logo,setLogo]=useState(club?.logo||logos[0]);
    const [color,setColor]=useState(club?.color||colors[0]);
    const before=club ? {name:club.name,logo:club.logo,color:club.color} : null;
    function submit(event){
      event.preventDefault();
      run('admin_save_club',{p_club:club?.id??null,p_name:name.trim(),p_logo:logo,p_color:color,p_before:before},
        club?'פרטי הקבוצה עודכנו':'הקבוצה נוצרה');
    }
    return h('form',{className:'ycl-form',onSubmit:submit},
      h('div',{className:'ycl-brand',style:{'--ycl-color':color}},
        h('span',{'aria-hidden':true},logo),h('b',{dir:'auto'},name.trim()||'קבוצה חדשה')),
      h('label',null,'שם הקבוצה',
        h('input',{value:name,required:true,maxLength:60,dir:'auto',onChange:e=>setName(e.target.value),placeholder:'למשל, אריות ירכא'})),
      h('fieldset',null,h('legend',null,'סמל הקבוצה'),
        h('div',{className:'ycl-palette'},logos.map(icon=>button(icon,()=>setLogo(icon),'ycl-icon',
          {key:icon,'aria-pressed':icon===logo,'aria-label':'בחירת סמל '+icon})))),
      h('fieldset',null,h('legend',null,'צבע הקבוצה'),
        h('div',{className:'ycl-palette'},colors.map(value=>button(color===value?'✓':'',()=>setColor(value),'ycl-color',
          {key:value,style:{background:value},'aria-pressed':color===value,'aria-label':'בחירת צבע '+value})))),
      h('div',{className:'ycl-row'},
        button(club?'שמירת שינויים':'יצירת קבוצה',null,'ycl-primary',{type:'submit',disabled:!name.trim()||
          (club&&club.name===name.trim()&&club.logo===logo&&club.color===color)}),button('ביטול',cancel)));
  }

  function internationalPhone(input){
    const digits=String(input||'').replace(/\D/g,'');
    if(!digits)return '';
    if(digits.startsWith('0'))return '972'+digits.slice(1);
    return digits.length===9?'972'+digits:digits;
  }

  function pendingDevices(club,person){
    if(club.frozen)return [];
    return (person.device_requests||[]).filter(req=>Date.parse(req.expires_at)>Date.now());
  }
  function requestCount(club){
    return (club.managers||[]).reduce((n,p)=>n+pendingDevices(club,p).length,0);
  }

  function ManagerCard({club,person,run}){
    const requests=pendingDevices(club,person);
    const appointmentId=person.user_id?null:person.invite_id||null;
    const expired=appointmentId&&Date.parse(person.expires_at)<=Date.now();
    function remove(){
      const label=appointmentId?'לבטל את המינוי':'להסיר את הרשאת הניהול';
      if(!window.confirm(label+' עבור '+person.full_name+' בקבוצה '+club.name+'?'))return;
      run('admin_remove_club_manager',{p_club:club.id,p_user:person.user_id||null,p_invite:appointmentId},
        appointmentId?'המינוי בוטל':'הרשאת הניהול הוסרה');
    }
    function decide(req,approve){
      const question=(approve?'לאשר חיבור':'לדחות בקשת חיבור')+' של '+person.full_name+' בקבוצה '+club.name+'?';
      const check=approve?'השוו את המזהה עם מה שמופיע במכשיר של המנהל. אשרו רק אם הוא זהה.\n':'';
      if(!window.confirm(question+'\n'+check+'מזהה הבקשה \u2066'+req.reference+'\u2069'))return;
      run('admin_decide_club_device',{p_club:club.id,p_request:req.id,p_approve:approve},
        approve?'הבקשה אושרה. המנהל יכול להשלים את החיבור במכשיר שלו.':'בקשת החיבור נדחתה');
    }
    return h('div',{className:'ycl-person'},
      h('div',null,h('strong',null,h('bdi',null,person.full_name)),' · ',h('bdi',{dir:'ltr'},person.phone),
        person.user_id&&h('p',null,window.LeagueCaptain?.badge('manager'),
          person.session_active?'חיבור הניהול פעיל':'המינוי נשמר. אין חיבור פעיל.'),
        expired?h('p',null,'זמן ההפעלה עבר. בטלו את המינוי ובחרו מחדש.'):
          person.awaiting_device?h('p',null,'הבקשה אושרה. ממתין לחיבור המכשיר.'):
          appointmentId&&person.auto_device?h('p',null,'ממתין לפתיחת האתר במכשיר ההרשמה'):
          appointmentId&&person.pair_required&&!requests.length&&h('p',null,'ממתין לבקשת חיבור מהמכשיר של המנהל.'),
        appointmentId&&!expired&&h('p',null,'ניתן להפעיל עד '+date(person.expires_at)+'. אין צורך לשלוח קישור.')),
      requests.length>0&&h('div',{className:'ycl-requests'},
        h('strong',null,'בקשות חיבור ('+requests.length+')'),
        h('p',null,'בקשו מהמנהל להראות את המזהה במכשיר שלו. אשרו רק אם ששת התווים זהים.'),
        person.session_active&&h('p',null,'המכשיר הקודם נשאר מחובר עד לחיבור המכשיר החדש.'),
        requests.map(req=>h('div',{className:'ycl-request',key:req.id,role:'group','aria-label':person.full_name+' · '+req.reference},
          h('bdi',{dir:'ltr'},req.reference),h('p',null,'בתוקף עד '+date(req.expires_at)),
          h('div',{className:'ycl-row'},
            button('אישור חיבור',()=>decide(req,true),'ycl-primary'),
            button('דחיית בקשה',()=>decide(req,false),'ycl-danger'))))),
      h('div',{className:'ycl-row'},
        (appointmentId||person.user_id)&&button(appointmentId?'ביטול מינוי':'הסרת מנהל',remove,'ycl-danger')));
  }

  function Managers({club,run}){
    const [search,setSearch]=useState('');
    const [selection,select]=useState(null);
    const needle=search.trim().toLocaleLowerCase();
    const digits=/^[+\d\s().-]+$/.test(needle)?needle.replace(/\D/g,''):'';
    const candidates=club.candidates||[];
    const choices=candidates.filter(p=>p.full_name.toLocaleLowerCase().includes(needle)||
      digits&&[p.phone,internationalPhone(p.phone)].some(number=>number.includes(digits)));
    // Polling replaces the objects. Keep a selection only for the same player and contact details.
    const selected=selection&&choices.find(p=>p.player_id===selection.player_id&&p.phone===selection.phone&&p.full_name===selection.full_name);
    useEffect(()=>{if(selection&&!selected)select(null);},[selection,selected]);
    const count=requestCount(club);
    function appoint(person){
      if(!window.confirm('למנות את '+person.full_name+' ('+person.phone+') למנהל בקבוצה '+club.name+' בלבד?'))return;
      run('admin_appoint_registered_player',{p_club:club.id,p_player:person.player_id},()=>{
        select(null);setSearch('');
        return 'המינוי נשמר. אין צורך לשלוח קישור.';
      });
    }
    return h('details',{className:'ycl-section'},
      h('summary',null,'מנהלי הקבוצה ('+club.managers.length+')',
        count>0&&h('span',{className:'ycl-count'},'בקשות חיבור ('+count+')')),
      !club.managers.length&&h('p',null,'כרגע רק מנהל האתר מנהל את הקבוצה.'),
      club.managers.map(person=>h(ManagerCard,{key:person.player_id,person,club,run})),
      !club.frozen&&(!candidates.length?
        h('p',{className:'ycl-no-candidates'},club.managers.length?'אין שחקנים מאושרים נוספים למינוי.':
          'פתחו את ״הזמנת שחקנים לקבוצה״ ושלחו קישור הצטרפות. אחרי אישור השחקן בכרטיסי השחקנים, רעננו כאן כדי למנות אותו.'):
        h('form',{className:'ycl-form',onSubmit:event=>{
          event.preventDefault();
          if(selected)appoint(selected);
        }},
          h('strong',null,'מינוי מנהל מתוך שחקני הקבוצה'),
          h('label',null,'חיפוש לפי שם או טלפון',
            h('input',{type:'search',value:search,autoComplete:'off',maxLength:80,dir:'auto',
              onChange:e=>{setSearch(e.target.value);select(null);}})),
          h('label',null,'בחירת שחקן מאושר',
            h('select',{'aria-label':'בחירת שחקן מאושר',value:selected?.player_id||'',disabled:!choices.length,required:true,
              onChange:e=>select(choices.find(p=>p.player_id===e.target.value)||null)},
              h('option',{value:''},choices.length?'בחרו שחקן…':'לא נמצאו שחקנים'),
              choices.map(p=>h('option',{value:p.player_id,key:p.player_id},p.full_name+' · '+p.phone)))),
          selected&&h('p',null,selected.device_ready?'לשחקן יש 7 ימים לפתוח את האתר במכשיר שבו נרשם ולהפעיל את הניהול.':
            'לאחר המינוי השחקן יוכל לבקש חיבור מהאתר תוך 7 ימים. הבקשה תופיע כאן לאישורך.'),
          button('מינוי למנהל',null,'ycl-primary',{type:'submit',disabled:!selected}))));
  }

  function History({db,club}){
    const [open,setOpen]=useState(false);
    const [rows,setRows]=useState([]);
    const [before,setBefore]=useState(null);
    const [loading,setLoading]=useState(false);
    const [more,setMore]=useState(false);
    const [error,setError]=useState(false);
    const [attempt,retry]=useState(0);
    useEffect(()=>{
      if(!open)return;
      let live=true;
      async function load(){
        setLoading(true);
        setError(false);
        try{
          const res=await request(db,'admin_club_history',{p_club:club.id,p_before:before});
          if(res.error||!Array.isArray(res.data))throw res.error;
          if(live){
            setRows(prev=>before?[...prev,...res.data]:res.data);
            setMore(res.data.length===30);
          }
        }catch{if(live)setError(true);}
        finally{if(live)setLoading(false);}
      }
      load();
      return ()=>{live=false;};
    },[db,club.id,open,before,attempt]);
    return h('details',{className:'ycl-section',onToggle:e=>{
      setOpen(e.currentTarget.open);
      if(!e.currentTarget.open){setRows([]);setBefore(null);setMore(false);}
    }},
      h('summary',null,'יומן פעולות מנהלים'),
      !loading&&!error&&!rows.length&&h('p',null,'טרם נרשמו פעולות ניהול בקבוצה.'),
      h('ol',{className:'ycl-log'},rows.map(entry=>h('li',{key:entry.id},
        h('strong',null,describe(entry.action)),h('time',{dateTime:entry.created_at},date(entry.created_at)),
        h('p',null,h('bdi',null,entry.actor||'חשבון שנמחק'),entry.affected&&' ← ',entry.affected&&h('bdi',null,entry.affected))))),
      loading?h('p',{role:'status'},'טוען פעולות…'):error?button('טעינה מחדש',()=>retry(n=>n+1)):
        more&&button('פעולות קודמות',()=>setBefore(rows.at(-1).id)));
  }

  function Panel({db,showToast,onSwitch,current,requestRevision}){
    const [data,setData]=useState(null);
    const [selected,setSelected]=useState(current.id);
    const [mode,setMode]=useState('view');
    const [busy,setBusy]=useState(false);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [revision,refresh]=useState(0);
    const inFlight=useRef(false);
    const owner=data?.owner===true;
    const club=data?.clubs.find(c=>c.id===selected)||data?.clubs.find(c=>c.id===current.id);
    const editing=mode!=='view';
    // Keep pending counts current while preserving any in-progress club edit.
    const loadedRequests=useRef(requestRevision);
    useEffect(()=>{
      if(editing||busy||loading||loadedRequests.current===requestRevision)return;
      loadedRequests.current=requestRevision;
      refresh(n=>n+1);
    },[requestRevision,editing,busy,loading]);
    useEffect(()=>{
      let live=true;
      setLoading(true);
      setError('');
      async function load(){
        try{
          const res=await request(db,'admin_clubs');
          if(res.error||!res.data?.clubs?.length)throw res.error;
          if(!live)return;
          setData(res.data);
          // Reuse the server's canonical display fields after a save or refresh.
          const active=res.data.clubs.find(c=>c.id===current.id);
          if(active){
            const {id,name,logo,color}=active;
            window.dispatchEvent(new CustomEvent('league-club-updated',{detail:{id,name,logo,color}}));
          }
        }catch(e){
          if(live){setData(null);setError(e?.code==='42501'?errorText(e):'טעינת הקבוצות נכשלה');}
        }finally{if(live)setLoading(false);}
      }
      load();
      return ()=>{live=false;};
    },[db,revision]);
    // Refresh owner approvals quietly. A foreground action supersedes any pending read.
    useEffect(()=>{
      if(!owner||busy||loading||editing)return;
      let live=true,polling=false;
      async function poll(){
        if(!live||document.hidden||polling||inFlight.current)return;
        polling=true;
        try{
          const res=await request(db,'admin_clubs');
          if(res.error)throw res.error;
          if(live&&!inFlight.current&&res.data?.clubs?.length)setData(res.data);
        }catch(e){
          if(live&&!inFlight.current&&e?.code==='42501'){setData(null);setError(errorText(e));}
        }finally{polling=false;}
      }
      const timer=setInterval(poll,15000);
      document.addEventListener('visibilitychange',poll);
      return ()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',poll);};
    },[db,owner,busy,loading,editing,revision]);
    function reload(){setMode('view');refresh(n=>n+1);}
    async function run(rpc,args,message){
      if(inFlight.current)return false;
      inFlight.current=true;setBusy(true);setError('');
      try{
        const res=await request(db,rpc,args);
        if(res.error||(rpc==='admin_decide_club_device'&&res.data!==true))throw res.error;
        showToast(typeof message==='function'?message(res.data):message);
        if(rpc==='admin_save_club')setSelected(res.data);
        if(rpc==='admin_freeze_club'&&args.p_club===current.id){
          onSwitch(current.id);
        }else reload();
        return true;
      }catch(e){
        if(e?.code==='42501')setData(null);
        setError(errorText(e));showToast(errorText(e),'error');
        return false;
      }finally{inFlight.current=false;setBusy(false);}
    }
    function freeze(){
      const msg=club.frozen?'להפעיל מחדש את '+club.name+'?':
        'להקפיא את '+club.name+'? הגישה למנהלי הקבוצה ולשחקנים תיעצר. הנתונים יישמרו.';
      if(window.confirm(msg))run('admin_freeze_club',{p_club:club.id,p_frozen:!club.frozen},
        club.frozen?'הקבוצה הופעלה':'הקבוצה הוקפאה');
    }
    if(!club)return h('div',{className:'ycl-body'},error?h('p',{role:'alert'},error,' ',button('רענון הרשימה',reload)):
      h('p',{role:'status'},'טוען קבוצות…'));
    return h('fieldset',{disabled:busy||loading,className:'ycl-body','aria-busy':busy||loading},
      h('div',{className:'ycl-row ycl-header'},
        h('strong',null,owner?'כל הקבוצות ('+data.clubs.length+')':'הקבוצה שלי'),
        button('רענון',reload,'ycl-text',{disabled:editing&&!error})),
      owner&&data.clubs.length>1&&stats(data.clubs),
      owner&&!editing&&data.clubs.filter(c=>c.id!==club.id&&requestCount(c)>0).map(c=>
        button(c.name+' · בקשות חיבור ('+requestCount(c)+')',()=>{setSelected(c.id);setError('');},'ycl-pending',{key:c.id})),
      error&&h('p',{role:'alert'},error),
      !editing&&h('div',{className:'ycl-row'},
        h('select',{value:club.id,'aria-label':'בחירת קבוצה לניהול',onChange:e=>{
          const id=Number(e.target.value);
          setSelected(id);setError('');
          if(!owner&&id!==current.id)onSwitch(id);
        }},data.clubs.map(c=>h('option',{key:c.id,value:c.id},c.id+' · '+c.name+(c.frozen?' (מוקפאת)':'')))),
        owner&&button('＋ קבוצה חדשה',()=>setMode('new'),'ycl-primary')),
      editing?h(ClubForm,{club:mode==='new'?null:club,run,cancel:()=>{setMode('view');setError('');}}):
        h('div',{className:'ycl-card',key:club.id},
          h('div',{className:'ycl-brand',style:{'--ycl-color':club.color}},
            h('span',{'aria-hidden':true},club.logo),h('div',null,
              h('small',null,'קבוצה '+club.id+(club.frozen?' · מוקפאת':club.id===current.id?' · בניהול עכשיו':'')),
              h('b',{dir:'auto'},club.name))),
          (owner||club.id===current.id)&&stats([club]),
          h('div',{className:'ycl-row'},
            club.id!==current.id&&button('מעבר לניהול הקבוצה',()=>onSwitch(club.id),'ycl-primary'),
            (owner||club.id===current.id)&&button('עריכת פרטי הקבוצה',()=>setMode('edit'))),
          !club.frozen&&h('details',{className:'ycl-section'},h('summary',null,'הזמנת שחקנים לקבוצה'),
            h(Share,{club,showToast})),
          owner&&h(Managers,{club,run}),
          owner&&h(History,{club,db,key:revision}),
          owner&&button(club.frozen?'הפעלה מחדש':'הקפאת הקבוצה',freeze,club.frozen?'ycl-primary':'ycl-danger')));
  }

  // While the owner panel is closed, read just the total, never the club rosters.
  function PendingDeviceCount({db}){
    const [count,setCount]=useState(0);
    useEffect(()=>{
      let live=true,polling=false;
      async function poll(){
        if(!live||polling||document.hidden||navigator.onLine===false)return;
        polling=true;
        try{
          const {data,error}=await request(db,'admin_pending_device_count');
          if(error)throw error;
          if(live&&Number.isInteger(data))setCount(data);
        }catch(error){
          if(live&&error?.code==='42501')setCount(0);
        }finally{polling=false;}
      }
      poll();
      const timer=setInterval(poll,30000);
      document.addEventListener('visibilitychange',poll);
      window.addEventListener('online',poll);
      return ()=>{
        live=false;
        clearInterval(timer);
        document.removeEventListener('visibilitychange',poll);
        window.removeEventListener('online',poll);
      };
    },[db]);
    return count>0?h('span',{className:'ycl-count',role:'status'},'בקשות חיבור ('+count+')'):null;
  }

  window.LeagueClubsAdmin=function LeagueClubsAdmin(props){
    const current=window.LeagueClub.current();
    const [open,setOpen]=useState(false);
    if(!current?.owner&&!current?.manager)return null;
    return h('section',{className:'ycl-root',dir:'rtl'},
      h('h2',null,h('button',{type:'button',className:'yfa-section-toggle','aria-expanded':open,
        'aria-controls':'ycl-panel',onClick:()=>setOpen(!open)},
        h('span',{className:'ycl-title'},h('span',null,current.owner?'ניהול קבוצות':'הגדרות הקבוצה'),
          current.owner&&!open&&h(PendingDeviceCount,{db:props.db})),
        h('span',{className:'ycl-name'},current.logo+' '+current.name),
        h('span',{'aria-hidden':true},open?'⌃':'⌄'))),
      h('div',{id:'ycl-panel',hidden:!open},open&&h(Panel,{...props,current})));
  };
})();
