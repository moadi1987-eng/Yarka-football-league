// Loaded before Supabase initialization. Private recovery links are deliberately
// separate from the public invitation and never consumed by a link preview.
window.LeagueManagerDevice = (() => {
  'use strict';
  const {createElement:h,useState,useEffect,useRef,Fragment}=window.React;
  const hash=new URLSearchParams(location.hash.slice(1));
  let recovery=hash.get('activate');
  if(recovery!==null){
    try{history.replaceState(history.state,'',location.pathname+location.search);}
    catch{location.hash='';}
  }
  const normalize=value=>value.replace(/\D/g,'').replace(/^972/,'0');
  const validTicket=value=>/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
  const validPhone=value=>/^\d{9,15}$/.test(value);
  async function hasAccount(db){
    const {data,error}=await db.auth.getSession();
    return !!(error || data?.session);
  }
  async function activate(db,remember,club,phone,ticket,automatic){
    if(!validPhone(phone)||!validTicket(ticket)||await hasAccount(db))return false;
    const samePlayer=()=>!automatic || (remember.player.read()===phone && remember.player.device()===ticket);
    if(!samePlayer())return false;
    const {data,error}=await db.functions.invoke('club-device',{body:{club:club.id,phone,ticket}});
    if(error || !data?.access_token || !data?.refresh_token || !samePlayer() || await hasAccount(db))return false;
    remember.admin.setRemember(remember.player.isRemembered());
    const result=await db.auth.setSession({access_token:data.access_token,refresh_token:data.refresh_token});
    if(result.error||!result.data?.session)return false;
    remember.player.clearDevice();
    if(!automatic)remember.player.save(phone);
    recovery=null;
    return true;
  }

  function Recovery({db,remember,club}){
    const [phone,setPhone]=useState('');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    async function submit(event){
      event.preventDefault();
      if(busy)return;
      setBusy(true);
      setError('');
      try{
        if(await activate(db,remember,club,normalize(phone),recovery,false)){
          location.replace('/?club='+club.id+'&manage=1');
          return;
        }
        setError('בדקו את מספר הטלפון. אם הקישור כבר נוצל או פג תוקפו, בקשו ממנהל האתר קישור חדש.');
      }catch{setError('ההפעלה לא הושלמה. בדקו את החיבור ונסו שוב.');}
      finally{setBusy(false);}
    }
    return h('main',{className:'max-w-sm mx-auto px-4 py-12'},
      h('h1',{className:'text-3xl text-lime-400 font-black'},club.logo+' '+club.name),
      h('h2',{className:'text-xl font-bold mb-3'},'הפעלת ניהול במכשיר הזה'),
      h('p',{className:'mb-4'},'הזינו את מספר הטלפון שאיתו נרשמתם לקבוצה. לאחר ההפעלה הניהול יעבור למכשיר הזה.'),
      h('form',{onSubmit:submit},
        h('label',null,'מספר הטלפון של השחקן',
          h('input',{type:'tel',autoComplete:'tel',maxLength:24,required:true,dir:'ltr',value:phone,
            className:'w-full bg-stone-950 border border-lime-500/20 rounded px-4 py-3 mb-3',
            onChange:e=>setPhone(e.target.value)})),
        error && h('p',{role:'alert',className:'text-red-400 mb-3'},error),
        h('button',{className:'league-button',disabled:busy||!validPhone(normalize(phone))},busy?'בודקים…':'הפעלת ניהול')),
      h('a',{className:'league-muted',href:'/?club='+club.id},'חזרה לקבוצה'));
  }
  return function ManagerDevice({db,remember,user,club,children}){
    const running=useRef(false);
    const [notice,setNotice]=useState('');
    useEffect(()=>{
      if(user||recovery!==null||club.frozen)return;
      let live=true;
      const check=async()=>{
        const phone=remember.player.read(),ticket=remember.player.device();
        if(!live||running.current||document.hidden||!validPhone(phone)||!validTicket(ticket))return;
        running.current=true;
        try{
          const {data,error}=await db.rpc('club_device_ready',{p_phone:phone,p_device:ticket});
          if(!live||error||data!==true)return;
          const ok=await activate(db,remember,club,phone,ticket,true);
          if(live)setNotice(ok?'מונית למנהל הקבוצה. לחצו על ״ניהול״ למעלה.':
            'הפעלת הניהול לא הושלמה. אפשר לבקש ממנהל האתר קישור אישי.');
        }catch{ /* Ordinary player access stays available while offline. */ }
        finally{running.current=false;}
      };
      check();
      const timer=setInterval(check,30000);
      window.addEventListener('league-device-ready',check);
      window.addEventListener('focus',check);
      document.addEventListener('visibilitychange',check);
      return ()=>{live=false;clearInterval(timer);window.removeEventListener('league-device-ready',check);
        window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check);};
    },[db,remember,user,club.id,club.frozen]);
    useEffect(()=>{
      if(!notice)return;
      const timer=setTimeout(()=>setNotice(''),8000);
      return ()=>clearTimeout(timer);
    },[notice]);
    if(recovery!==null && !user)return h(Recovery,{db,remember,club});
    return h(Fragment,null,notice&&h('p',{role:'status',className:'league-offer'},notice),children);
  };
})();
