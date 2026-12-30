// Club administration is separate from the selected club's match management.
// Links contain no email or credentials. The server authorizes each operation.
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
      23505:'הכתובת כבר רשומה לניהול או שקיימת עבורה הזמנה פעילה.',
      40001:'הנתונים השתנו. יש לרענן את הרשימה לפני ניסיון נוסף.',
      '22023':'יש לבדוק את השם, הסמל או כתובת המייל.'
    })[error?.code]||'לא התקבל אישור מהשרת. יש לרענן את הרשימה ולבדוק אם השינוי נשמר.';
  }
  function button(text,onClick,kind='',props={}){
    return h('button',{type:'button',className:'ycl-btn '+kind,onClick,...props},text);
  }
  function request(db,name,args){
    const query=db.rpc(name,args);
    return query.abortSignal&&window.AbortSignal?.timeout?query.abortSignal(AbortSignal.timeout(18000)):query;
  }
  function link(club,manage=false){
    return window.location.origin+'/?club='+club.id+(manage?'&manage=1':'');
  }
  function stats(clubs){
    const columns=[['players','שחקנים מאושרים'],['games','משחקים'],['requests','בקשות למגרש בהמתנה']];
    return h('dl',{className:'ycl-stats'},columns.map(([field,label])=>
      h('div',{key:field},h('dt',null,label),h('dd',null,clubs.reduce((n,c)=>n+c[field],0)))));
  }

  function Share({club,manage,showToast}){
    const url=link(club,manage);
    const field=useRef();
    const text=manage ? club.logo+' הוזמנת לניהול '+club.name+' בירכא ליג.\nפתחו את הקישור והתחברו עם כתובת המייל שנרשמה לניהול.':
      club.logo+' הצטרפו ל'+club.name+' בירכא ליג!\nבקישור תוכלו להירשם לקבוצה ולמשחקים ⚽';
    async function copy(){
      try{await navigator.clipboard.writeText(url);showToast('הקישור הועתק');}
      catch{field.current?.focus();field.current?.select();showToast('אפשר להעתיק את הקישור המסומן');}
    }
    return h('div',{className:'ycl-share'},
      h('input',{ref:field,type:'text',dir:'ltr',readOnly:true,value:url,onFocus:e=>e.target.select(),
        'aria-label':manage?'קישור לכניסת מנהל':'קישור להצטרפות שחקנים'}),
      h('div',{className:'ycl-row'},
        button('העתקת קישור',copy),
        h('a',{className:'ycl-btn ycl-whatsapp',href:'https://api.whatsapp.com/send?text='+encodeURIComponent(text+'\n'+url),
          target:'_blank',rel:'noopener noreferrer'},manage?'הזמנת מנהל בוואטסאפ':'שיתוף בוואטסאפ')));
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

  function Managers({club,run,showToast}){
    const [email,setEmail]=useState('');
    async function appoint(event){
      event.preventDefault();
      const address=email.trim().toLowerCase();
      if(!window.confirm('לאשר הרשאת ניהול לקבוצה '+club.name+' בלבד עבור\n'+address+'?'))return;
      const ok=await run('admin_assign_club_manager',{p_club:club.id,p_email:address},status=>
        status==='assigned'?'המנהל קיבל גישה לקבוצה':'ההזמנה ממתינה לאימות המייל. אפשר לשתף את קישור הכניסה.');
      if(ok)setEmail('');
    }
    function remove(person){
      const label=person.invite_id?'לבטל את ההזמנה':'להסיר את הרשאת הניהול';
      if(!window.confirm(label+' עבור '+person.email+' בקבוצה '+club.name+'?'))return;
      run('admin_remove_club_manager',{p_club:club.id,p_user:person.user_id,p_invite:person.invite_id},
        person.invite_id?'ההזמנה בוטלה':'הרשאת הניהול הוסרה');
    }
    return h('details',{className:'ycl-section'},
      h('summary',null,'מנהלי הקבוצה והזמנות ('+club.managers.length+')'),
      !club.managers.length&&h('p',null,'כרגע רק מנהל האתר מנהל את הקבוצה.'),
      club.managers.map(person=>h('div',{className:'ycl-person',key:person.user_id||person.invite_id},
        h('div',null,h('bdi',{dir:'ltr'},person.email),
          h('p',null,!person.invite_id?'מנהל קבוצה':Date.parse(person.expires_at)<=Date.now()?
            'ההזמנה פגה. אפשר להזמין שוב.':'ממתין לאימות עד '+date(person.expires_at))),
        button(person.invite_id?'ביטול הזמנה':'הסרת מנהל',()=>remove(person),'ycl-danger'))),
      !club.frozen&&h('form',{className:'ycl-form',onSubmit:appoint},
        h('label',null,'מינוי מנהל לפי כתובת מייל',
          h('input',{type:'email',dir:'ltr',required:true,autoComplete:'off',maxLength:254,
            value:email,onChange:e=>setEmail(e.target.value),placeholder:'name@example.com'})),
        button('אישור מינוי',null,'ycl-primary',{type:'submit',disabled:!email.trim()}),
        h('p',null,'בעלי חשבון מאומת יקבלו גישה מיד. כתובת חדשה תמתין לאימות במשך 7 ימים.'),
        h('strong',null,'קישור כניסה למנהל'),
        h('p',null,'אחרי המינוי שלחו למנהל את קישור הכניסה. עליו לפתוח אותו ולהתחבר עם המייל שאישרתם.'),
        h(Share,{club,showToast,manage:true})));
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

  function Panel({db,showToast,onSwitch,current}){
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
    useEffect(()=>{
      let live=true;
      setLoading(true);
      setError('');
      async function load(){
        try{
          const res=await request(db,'admin_clubs');
          if(res.error||!res.data?.clubs?.length)throw res.error;
          if(live)setData(res.data);
        }catch(e){
          if(live){setData(null);setError(e?.code==='42501'?errorText(e):'טעינת הקבוצות נכשלה');}
        }finally{if(live)setLoading(false);}
      }
      load();
      return ()=>{live=false;};
    },[db,revision]);
    function reload(){setMode('view');refresh(n=>n+1);}
    async function run(rpc,args,message){
      if(inFlight.current)return false;
      inFlight.current=true;setBusy(true);setError('');
      try{
        const res=await request(db,rpc,args);
        if(res.error)throw res.error;
        showToast(typeof message==='function'?message(res.data):message);
        if(rpc==='admin_save_club')setSelected(res.data);
        if(['admin_freeze_club','admin_save_club'].includes(rpc)&&args.p_club===current.id){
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
          owner&&h(Managers,{club,run,showToast}),
          owner&&h(History,{club,db,key:revision}),
          owner&&button(club.frozen?'הפעלה מחדש':'הקפאת הקבוצה',freeze,club.frozen?'ycl-primary':'ycl-danger')));
  }

  window.LeagueClubsAdmin=function LeagueClubsAdmin(props){
    const current=window.LeagueClub.current();
    const [open,setOpen]=useState(false);
    if(!current?.owner&&!current?.manager)return null;
    return h('section',{className:'ycl-root',dir:'rtl'},
      h('h2',null,h('button',{type:'button',className:'yfa-section-toggle','aria-expanded':open,
        'aria-controls':'ycl-panel',onClick:()=>setOpen(!open)},
        h('span',null,current.owner?'ניהול קבוצות':'הגדרות הקבוצה'),
        h('span',{className:'ycl-name'},current.logo+' '+current.name),
        h('span',{'aria-hidden':true},open?'⌃':'⌄'))),
      h('div',{id:'ycl-panel',hidden:!open},open&&h(Panel,{...props,current})));
  };
})();
