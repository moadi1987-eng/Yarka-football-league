// A tab always uses the same scope. Switching remounts the entire application,
// including its subscriptions, roster, saved phone hints and Supabase client.
window.LeagueClub = (() => {
  'use strict';
  const key = 'yfl_active_club';
  const search = new URLSearchParams(location.search);
  const valid = id => /^[1-9]\d{0,14}$/.test(String(id));
  let saved;
  try { saved = sessionStorage.getItem(key); } catch {}
  if(!valid(saved))try { saved = localStorage.getItem(key); } catch {}
  const requested = search.get('club') ?? (valid(saved) ? saved : '1');
  const id = valid(requested) ? Number(requested) : 0;
  let club = {id, owner:false, manager:false};
  const current = () => club;
  const switchTo = next => {
    if (valid(next)) location.assign('/?club=' + next + '&manage=1');
  };
  const switchHome = next => {
    if(club.owner && valid(next) && Number(next)!==id) location.assign('/?club='+next);
  };
  const scope = value => id === 1 ? value : value + ':club:' + id;
  const selector = { 'x-client-info': 'yarka-club/' + id };
  const filter = 'club_id=eq.' + id;
  const uuid = value => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value : null;

  function Gate({db,App,AdminLogin,remember,openAsPlayer}) {
    const {createElement:h,useState,useEffect} = window.React;
    const [result,setResult] = useState(null);
    const [login,setLogin] = useState(search.get('manage')==='1');
    useEffect(() => {
      let active=true, serial=0, received=false, account=null, checked=0;
      async function refresh(user,claim) {
        const task=++serial;
        const fresh=()=>active && task===serial;
        const params=new URLSearchParams(location.search);
        const args={
          p_game:uuid(params.get('game') || params.get('report')),
          p_alert:uuid(params.get('alert'))
        };
        const timeout=setTimeout(()=>{if(fresh()){serial++;setResult({failed:true});}},18000);
        try {
          if(user && claim) {
            const {error}=await db.rpc('claim_club_management');
            if(error) throw error;
          }
          if(!fresh())return;
          const {data,error}=await db.rpc('club_context',args);
          if(!fresh())return;
          if(error || !data)throw error || Error('club context');
          if(valid(data.redirect) && data.redirect!==id) {
            const url=new URL(location.href);
            url.searchParams.set('club',data.redirect);
            location.replace(url);
            return;
          }
          // A manager can also play elsewhere. Re-enter using a separate client
          // and let the target club authorize that session from scratch.
          if(data.denied && user && id && valid(data.home) && Number(data.home)!==id && openAsPlayer){
            openAsPlayer();
            return;
          }
          if(data.denied || !id || data.id!==id || (!!user!==!!data.manager)){
            setResult({denied:true,home:data.home,account:!!user});
            return;
          }
          club=data;
          checked=Date.now();
          try { sessionStorage.setItem(key,String(id)); } catch {}
          try { localStorage.setItem(key,String(id)); } catch {}
          if(id!==1 && !params.has('club')) {
            const url=new URL(location.href);
            url.searchParams.set('club',id);
            history.replaceState(history.state,'',url);
          }
          setResult({ready:true,user});
        } catch {
          if(fresh())setResult({failed:true});
        } finally {clearTimeout(timeout);}
      }
      function apply(session,event) {
        const next=session?.user || null;
        if(account && next?.id!==account.id)setResult(null);
        account=next;
        const generation=++serial;
        // Avoid awaiting RPCs inside Supabase's auth lock.
        setTimeout(()=>{if(active && generation===serial)refresh(next,event!=='TOKEN_REFRESHED');},0);
      }
      const {data:sub}=db.auth.onAuthStateChange((event,session)=>{received=true;apply(session,event);});
      db.auth.getSession().then(({data,error})=>{
        if(!received && active)error?setResult({failed:true}):apply(data?.session);
      }).catch(()=>{if(!received && active)setResult({failed:true});});
      const initial=setTimeout(()=>{if(!serial && active)setResult({failed:true});},18000);
      const recheck=()=>{if(!document.hidden && checked && Date.now()-checked>30000)refresh(account,false);};
      const refreshCaptain=()=>{if(checked)refresh(account,false);};
      // A rename is a display update, never a switch, sign-in or role change.
      const refreshBrand=({detail})=>{
        if(!checked||!account||!club.manager||detail?.id!==id)return;
        const {name,logo,color}=detail;
        if(![name,logo,color].every(value=>typeof value==='string'))return;
        if(name===club.name&&logo===club.logo&&color===club.color)return;
        club={...club,name,logo,color};
        setResult(previous=>previous?.ready?{...previous}:previous);
      };
      window.addEventListener('league-captains-changed',refreshCaptain);
      window.addEventListener('league-club-updated',refreshBrand);
      const interval=setInterval(recheck,60000);
      window.addEventListener('focus',recheck);
      return ()=>{active=false;clearInterval(interval);clearTimeout(initial);sub.subscription.unsubscribe();window.removeEventListener('focus',recheck);
        window.removeEventListener('league-captains-changed',refreshCaptain);
        window.removeEventListener('league-club-updated',refreshBrand);};
    },[db]);
    if(result?.ready)return h(window.LeagueManagerDevice,{db,remember,user:result.user,club},
      window.LeagueCaptain?h(window.LeagueCaptain.Provider,{club,db},h(App,{user:result.user})):h(App,{user:result.user}));
    if(login && result?.denied && !result.account && id)
      return h(AdminLogin,{onBack:()=>setLogin(false)});
    const action={className:'league-offer'};
    return h('main',{className:'max-w-md mx-auto px-4 py-16 text-center'},
      h('h1',{className:'text-2xl font-black mb-4'},'⚽ ירכא ליג'),
      h('p',{role:'status'},!result?'טוענים את הקבוצה…':result.failed?'טעינת הקבוצה נכשלה. נסו שוב.':
        result.account?'לחשבון הזה אין הרשאת ניהול בקבוצה שנבחרה.':'הקבוצה אינה זמינה כרגע. בדקו את הקישור עם מנהל הקבוצה.'),
      result && h('button',{...action,onClick:()=>location.reload()},'רענון'),
      result?.denied && !result.account && !!id && h('button',{...action,onClick:()=>setLogin(true)},'כניסת מנהל האתר'),
      valid(result?.home) && h('button',{...action,onClick:()=>switchTo(result.home)},'מעבר לקבוצה שלי'),
      result?.account && h('button',{...action,onClick:async()=>{await db.auth.signOut({scope:'local'});location.reload();}},'יציאה מחשבון הניהול'),
      result?.denied && !result.account && id!==1 && h('a',{...action,href:'/?club=1'},'חזרה לירכא ליג'));
  }
  return {current,switchTo,switchHome,scope,selector,filter,Gate};
})();
