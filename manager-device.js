// Loaded before Supabase initialization. Private recovery links are deliberately
// separate from the public invitation and never consumed by a link preview.
window.LeagueManagerDevice = (() => {
  'use strict';
  const {createElement:h,useState,useEffect,Fragment}=window.React;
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
  async function activate(db,remember,club,phone,ticket,automatic,isCurrent=()=>true){
    if(!validPhone(phone)||!validTicket(ticket)||await hasAccount(db))return false;
    const samePlayer=()=>isCurrent() && (!automatic || (remember.player.read()===phone && remember.player.device()===ticket));
    if(!samePlayer())return false;
    const {data,error}=await db.functions.invoke('club-device',{body:{club:club.id,phone,ticket}});
    if(error || !data?.access_token || !data?.refresh_token || !samePlayer() || await hasAccount(db))return false;
    remember.admin.setRemember(remember.player.isRemembered());
    const result=await db.auth.setSession({access_token:data.access_token,refresh_token:data.refresh_token});
    if(result.error||!result.data?.session)return false;
    remember.player.clearDevice();
    window.LeagueManagerAccess?.forget(club.id);
    if(!automatic)remember.player.save(phone);
    recovery=null;
    return true;
  }
  // A device explicitly approved by the owner uses the same one-time exchange.
  window.LeagueActivateManager=activate;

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
        setError('בדקו את מספר הטלפון. אם פג התוקף, חזרו לקבוצה ובחרו ״מנהלים״ ואז ״בקשת חיבור למכשיר הזה״.');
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
    const [notice,setNotice]=useState('');
    const [problem,setProblem]=useState('');
    useEffect(()=>{
      if(user||recovery!==null||club.frozen){setProblem('');return;}
      let live=true,running=false,again=false;
      const check=async(manual=false)=>{
        const phone=remember.player.read(),ticket=remember.player.device();
        if(!live||document.hidden||!validPhone(phone)||!validTicket(ticket))return;
        // A tap can arrive while the first probe still sees a pre-appointment
        // snapshot. Coalesce taps and re-read the current device after it ends.
        if(running){if(manual)again=true;return;}
        running=true;
        let appointed=false;
        try{
          const {data,error}=await db.rpc('club_device_ready',{p_phone:phone,p_device:ticket});
          if(!live||remember.player.device()!==ticket||remember.player.read()!==phone)return;
          if(error)throw error;
          if(data!==true){
            setProblem(previous=>previous?'אין מינוי שממתין להפעלה במכשיר הזה. אפשר לבקש אישור ממנהל האתר.':'');
            return;
          }
          appointed=true;
          const ok=await activate(db,remember,club,phone,ticket,true);
          if(!ok)throw Error('Activation was not confirmed');
          if(live){
            setProblem('');
            setNotice('מונית למנהל הקבוצה. לחצו על ״ניהול״ למעלה.');
          }
        }catch{
          // Keep background checks quiet for ordinary players with no appointment.
          if(live&&(manual||appointed)&&remember.player.device()===ticket&&remember.player.read()===phone)
            setProblem(appointed?'הפעלת הניהול לא הושלמה. בדקו את החיבור ונסו שוב.':
              'לא ניתן לבדוק את המינוי כרגע. בדקו את החיבור ונסו שוב.');
        }finally{
          running=false;
          if(live&&again){again=false;check(true);}
        }
      };
      const request=()=>check(true);
      const resume=()=>check();
      check();
      const timer=setInterval(check,30000);
      window.addEventListener('league-device-ready',request);
      window.addEventListener('focus',resume);
      window.addEventListener('online',resume);
      document.addEventListener('visibilitychange',resume);
      return ()=>{live=false;clearInterval(timer);window.removeEventListener('league-device-ready',request);
        window.removeEventListener('focus',resume);window.removeEventListener('online',resume);
        document.removeEventListener('visibilitychange',resume);};
    },[db,remember,user,club.id,club.frozen]);
    useEffect(()=>{
      if(!notice)return;
      const timer=setTimeout(()=>setNotice(''),8000);
      return ()=>clearTimeout(timer);
    },[notice]);
    if(recovery!==null && !user)return h(Recovery,{db,remember,club});
    return h(Fragment,null,notice&&h('p',{role:'status',className:'league-offer'},notice),
      !user&&problem&&remember.player.device()&&h('div',{className:'league-offer'},
        h('p',{role:'alert'},problem),h('button',{type:'button',className:'league-muted',
          onClick:()=>window.dispatchEvent(new Event('league-device-ready'))},'בדיקת המינוי מחדש')),children);
  };
})();
