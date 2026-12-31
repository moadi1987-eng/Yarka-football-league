// A request is scoped to this tab, this club and the current player hint.
// The reference can be compared by phone. Only the private proof can sign in.
window.LeagueManagerAccess=(()=>{
  'use strict';
  const {createElement:h,useState,useEffect,useRef}=window.React;
  const normalize=value=>value.replace(/\D/g,'').replace(/^972/,'0');
  const phoneOK=value=>/^\d{9,15}$/.test(value);
  const key=id=>'yfl_manager_request:'+id;
  const forget=id=>{try{sessionStorage.removeItem(key(id));}catch{}};
  function resume(id,remember){
    try{
      const saved=JSON.parse(sessionStorage.getItem(key(id)));
      if(saved && saved.player===remember.player.read() && saved.id===id &&
         phoneOK(saved.phone) && /^[0-9a-f-]{36}$/i.test(saved.ticket) &&
         /^[A-Z0-9]{6}$/.test(saved.reference) && Date.parse(saved.expires_at)>Date.now())return saved;
    }catch{}
    forget(id);
    return null;
  }
  function ManagerAccess({db,remember,club}){
    const [request,setRequest]=useState(()=>resume(club.id,remember));
    const [open,setOpen]=useState(!!request);
    const [input,setInput]=useState(request?.phone||remember.player.read());
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const retry=useRef(null);
    const mounted=useRef(false);
    useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
    const phone=normalize(input);
    async function submit(e){
      e.preventDefault();
      if(busy || request || !phoneOK(phone))return;
      setBusy(true);
      setError('');
      const player=remember.player.read();
      try{
        const ticket=crypto.randomUUID();
        const {data,error}=await db.rpc('request_club_device',{p_phone:phone,p_device:ticket});
        if(error || !/^[A-Z0-9]{6}$/.test(data?.reference) || !(Date.parse(data.expires_at)>Date.now()))
          throw Error('request');
        if(!mounted.current || remember.player.read()!==player)return;
        const item={id:club.id,player,phone,ticket,reference:data.reference,expires_at:data.expires_at};
        try{sessionStorage.setItem(key(club.id),JSON.stringify(item));}catch{}
        setRequest(item);
      }catch{setError('שליחת הבקשה נכשלה. בדקו את החיבור ונסו שוב.');}
      finally{setBusy(false);}
    }
    useEffect(()=>{
      if(!request)return;
      let live=true,running=false;
      const deadline=Date.parse(request.expires_at);
      const same=()=>live && remember.player.read()===request.player;
      function finish(message){
        if(!live)return;
        live=false;
        forget(club.id);
        setRequest(null);
        setBusy(false);
        setError(message);
      }
      const expired=()=>finish('פג תוקף הבקשה. בדקו שנבחרה הקבוצה הנכונה ושמנהל האתר מינה אתכם, ונסו שוב.');
      async function check(){
        if(!live || running || document.hidden)return;
        if(!same())return finish('השחקן במכשיר השתנה. יש לשלוח בקשה חדשה.');
        if(Date.now()>=deadline)return expired();
        running=true;
        try{
          const {data,error}=await db.rpc('club_device_request_status',{p_phone:request.phone,p_device:request.ticket});
          if(!same())return;
          if(error)throw error;
          if(data==='expired'||Date.now()>=deadline)return expired();
          if(data==='rejected')return finish('הבקשה נדחתה. אפשר לברר את הסיבה עם מנהל האתר.');
          if(data==='pending'){setError('');return;}
          if(data!=='approved')throw Error('status');
          setBusy(true);
          setError('');
          if(await window.LeagueActivateManager(db,remember,club,request.phone,request.ticket,false,same)){
            live=false;
            forget(club.id);
          }else if(live){
            setError('החיבור לא הושלם. נבדוק שוב באופן אוטומטי.');
          }
        }catch{
          if(live)setError('לא הצלחנו לבדוק את הבקשה. ננסה שוב כשהחיבור יחזור.');
        }finally{
          running=false;
          if(live)setBusy(false);
        }
      }
      retry.current=check;
      check();
      const timer=setInterval(check,5000);
      const timeout=setTimeout(expired,Math.max(0,deadline-Date.now()));
      window.addEventListener('online',check);
      window.addEventListener('focus',check);
      document.addEventListener('visibilitychange',check);
      return ()=>{
        live=false;retry.current=null;
        clearInterval(timer);clearTimeout(timeout);
        window.removeEventListener('online',check);
        window.removeEventListener('focus',check);
        document.removeEventListener('visibilitychange',check);
      };
    },[db,remember,club.id,request]);
    return h('section',{className:'mb-6'},
      h('h3',{className:'text-lime-300 font-bold mb-2'},'מנהל קבוצה · '+club.name),
      !request && h('p',{className:'text-stone-300 text-sm mb-3'},
        'אחרי המינוי, הניהול ייפתח אוטומטית בדפדפן שבו נרשמת. במכשיר או בדפדפן אחר אפשר לבקש אישור ממנהל האתר.'),
      !open && h('button',{type:'button',className:'league-offer',onClick:()=>setOpen(true)},'בקשת חיבור למכשיר הזה'),
      open && !request && h('form',{onSubmit:submit},
        h('label',null,'מספר הטלפון שנרשמת איתו',
          h('input',{type:'tel',autoComplete:'tel',maxLength:24,required:true,dir:'ltr',value:input,
            className:'w-full bg-stone-950 border border-lime-500/20 rounded px-4 py-3 mb-3',
            onChange:e=>{setInput(e.target.value);setError('');}})),
        h('p',{className:'text-stone-300 text-sm mb-3'},'כשהחיבור יושלם, הניהול יעבור למכשיר הזה.'),
        h('button',{type:'submit',className:'league-button',disabled:busy||!phoneOK(phone)},busy?'שולחים…':'שליחת בקשת חיבור')),
      request && h('div',{role:'status',className:'text-center'},
        h('strong',null,busy?'מתחברים לניהול…':'בהמתנה לאישור מנהל האתר'),
        h('div',{dir:'ltr',className:'text-3xl text-lime-300 font-black tracking-wider py-3'},request.reference),
        h('p',{className:'text-sm text-stone-300'},'השווה עם מנהל האתר את ששת התווים של מזהה הבקשה. אין צורך להקליד אותם.'),
        h('p',{className:'text-sm mb-3'},'השאר את המסך פתוח עד החיבור. הבקשה בתוקף עד ',
          new Date(request.expires_at).toLocaleTimeString('he-IL',{hour:'2-digit',minute:'2-digit'}),'.'),
        h('button',{type:'button',className:'league-offer',disabled:busy,onClick:()=>retry.current?.()},'בדיקת מצב הבקשה')),
      error && h('p',{role:'alert',className:'text-red-400 text-sm mb-3'},error));
  }
  ManagerAccess.forget=forget;
  return ManagerAccess;
})();
