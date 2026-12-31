// Club administration is separate from the selected club's match management.
// Public join links and short-lived private device links have separate flows.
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
      23505:'כבר קיים מינוי או קישור להפעלה. יש לרענן את הרשימה.',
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

  function whatsappPhone(input){
    const digits=String(input||'').replace(/\D/g,'');
    if(!digits)return '';
    if(digits.startsWith('0'))return '972'+digits.slice(1);
    return digits.length===9?'972'+digits:digits;
  }

  function PrivateInvitation({club,person,device}){
    const phone=whatsappPhone(person.phone);
    if(!device||!person.invite_id||person.player_id!==device.player_id||
        whatsappPhone(device.phone)!==phone||Date.parse(device.expires_at)!==Date.parse(person.expires_at)||
        Date.now()>=Date.parse(device.expires_at))return null;
    const url=link(club)+'&manage=1#activate='+device.ticket;
    const message=club.logo+' קישור אישי לניהול '+club.name+' בירכא ליג\n'+
      'פתחו בטלפון והזינו את מספר הטלפון שלכם. הקישור חד־פעמי ובתוקף עד '+date(device.expires_at)+'. אין להעביר לאחרים.\n'+url;
    return h('div',{className:'ycl-private'},
      h('p',null,'שלחו את הקישור רק למספר של ',h('bdi',null,person.full_name),' ואשרו את השליחה בוואטסאפ.'),
      h('a',{className:'ycl-btn ycl-whatsapp',target:'_blank',rel:'noopener noreferrer',
        href:'https://api.whatsapp.com/send?phone='+phone+'&text='+encodeURIComponent(message),
        onClick:event=>{
          if(event.currentTarget.closest('fieldset:disabled')||Date.now()>=Date.parse(device.expires_at))
            event.preventDefault();
        }},
        'שליחה פרטית בוואטסאפ'));
  }

  function Managers({club,run}){
    const [search,setSearch]=useState('');
    const [selection,select]=useState(null);
    // The ticket lives only on this card until expiry, replacement or navigation.
    const [device,setDevice]=useState(null);
    useEffect(()=>{
      if(!device)return;
      const timer=setTimeout(()=>setDevice(null),Math.max(0,Date.parse(device.expires_at)-Date.now()));
      return ()=>clearTimeout(timer);
    },[device]);
    const needle=search.trim().toLocaleLowerCase();
    const digits=/^[+\d\s().-]+$/.test(needle)?needle.replace(/\D/g,''):'';
    const candidates=club.candidates||[];
    const choices=candidates.filter(p=>p.full_name.toLocaleLowerCase().includes(needle)||
      digits&&[p.phone,whatsappPhone(p.phone)].some(number=>number.includes(digits)));
    // A refreshed roster requires an explicit choice from the new snapshot.
    const selected=choices.includes(selection)?selection:null;
    function appoint(person){
      if(!window.confirm('למנות את '+person.full_name+' ('+person.phone+') למנהל בקבוצה '+club.name+' בלבד?\nודאו עם השחקן שהוא נרשם מהמכשיר שלו.'))return;
      run('admin_appoint_registered_player',{p_club:club.id,p_player:person.player_id},()=>{
        select(null);setSearch('');
        return 'המינוי נשמר. הניהול ייפתח במכשיר שבו השחקן נרשם.';
      });
    }
    function issue(person){
      const replacing=person.invite_id||person.user_id;
      const confirmText=(replacing?'להכין קישור חדש':'לאשר הזמנה לניהול')+' עבור '+person.full_name+
        ' ('+person.phone+') בקבוצה '+club.name+' בלבד?';
      if(!window.confirm(confirmText+(person.auto_device?'\nההפעלה האוטומטית במכשיר ההרשמה תבוטל.':
          person.invite_id?'\nהקישור הקודם יבוטל.':'')))return;
      setDevice(null);
      run('admin_issue_club_device',{p_club:club.id,p_player:person.player_id},data=>{
        select(null);setSearch('');
        if(!data||data.player_id!==person.player_id||whatsappPhone(data.phone)!==whatsappPhone(person.phone)||
            !/^[1-9]\d{8,14}$/.test(whatsappPhone(data.phone))||
            !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.ticket)||
            !(Date.parse(data.expires_at)>Date.now()))return 'יש לבדוק את מספר הטלפון ולהכין קישור חדש.';
        setDevice(data);
        return 'הקישור מוכן לשליחה פרטית בוואטסאפ';
      });
    }
    function remove(person,invitation){
      const label=invitation?(person.auto_device?'לבטל את המינוי':'לבטל את הקישור'):'להסיר את הרשאת הניהול';
      if(!window.confirm(label+' עבור '+person.full_name+' בקבוצה '+club.name+'?'))return;
      if(device?.player_id===person.player_id)setDevice(null);
      run('admin_remove_club_manager',{p_club:club.id,p_user:invitation?null:person.user_id,p_invite:invitation?person.invite_id:null},
        invitation?(person.auto_device?'המינוי בוטל':'הקישור בוטל'):'הרשאת הניהול הוסרה');
    }
    return h('details',{className:'ycl-section'},
      h('summary',null,'מנהלי הקבוצה והזמנות ('+club.managers.length+')'),
      !club.managers.length&&h('p',null,'כרגע רק מנהל האתר מנהל את הקבוצה.'),
      club.managers.map(person=>h('div',{className:'ycl-person',key:person.player_id},
        h('div',null,h('strong',null,h('bdi',null,person.full_name)),' · ',h('bdi',{dir:'ltr'},person.phone),
          person.user_id&&h('p',null,window.LeagueCaptain?.badge('manager'),'מנהל קבוצה פעיל'),
          person.invite_id&&h('p',null,Date.parse(person.expires_at)<=Date.now()?
            (person.auto_device?'זמן ההפעלה עבר. בטלו את המינוי ובחרו מחדש.':'הקישור פג. אפשר להכין קישור חדש.'):
            person.auto_device?'ממתין לפתיחת האתר במכשיר ההרשמה':'ממתין להפעלה עד '+date(person.expires_at)),
          person.auto_device&&Date.parse(person.expires_at)>Date.now()&&h('p',null,'ניתן להפעיל עד '+date(person.expires_at))),
        !club.frozen&&!person.auto_device&&h(PrivateInvitation,{club,person,device}),
        h('div',{className:'ycl-row'},
          !club.frozen&&button(person.invite_id&&!person.auto_device?'קישור חדש':'הפעלה במכשיר אחר',()=>issue(person)),
          person.invite_id&&button(person.auto_device?'ביטול מינוי':'ביטול הזמנה',()=>remove(person,true),'ycl-danger'),
          person.user_id&&button('הסרת מנהל',()=>remove(person,false),'ycl-danger')))),
      !club.frozen&&(!candidates.length?
        h('p',{className:'ycl-no-candidates'},club.managers.length?'אין שחקנים מאושרים נוספים למינוי.':
          'פתחו את ״הזמנת שחקנים לקבוצה״ ושלחו קישור הצטרפות. אחרי אישור השחקן בכרטיסי השחקנים, רעננו כאן כדי למנות אותו.'):
        h('form',{className:'ycl-form',onSubmit:event=>{
          event.preventDefault();
          if(selected)selected.device_ready?appoint(selected):issue(selected);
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
            'מכשיר ההרשמה אינו זמין. אפשר להכין קישור פרטי למספר של השחקן ולשלוח בוואטסאפ. הקישור חד־פעמי ותקף ל־30 דקות.'),
          button(selected&&!selected.device_ready?'הפעלה במכשיר אחר':'מינוי למנהל',null,'ycl-primary',{type:'submit',disabled:!selected}))));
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
          owner&&h(Managers,{club,run}),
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
