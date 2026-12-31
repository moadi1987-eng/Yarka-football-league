// Club-specific visual roles. Access to management is checked separately by the server.
window.LeagueCaptain=(()=>{
  'use strict';
  const {createElement:h,createContext,useContext,useState,useMemo}=window.React;
  const Context=createContext(null);
  const valid=role=>role==='owner'||role==='manager';

  function badge(role,withRoleText=false){
    if(!valid(role))return null;
    const gold=role==='owner';
    const label=gold?'סרט קפטן מוזהב · מנהל האתר':'סרט קפטן · מנהל קבוצה';
    const ink=gold?'#422502':'#0d3027';
    const face=gold?'#ffd456':'#f5faf8';
    return h('svg',{className:'yfc-captain yfc-captain-'+role,viewBox:'0 0 40 32',
      role:'img','aria-label':label,focusable:false},
      !withRoleText&&h('title',null,label),
      gold&&h('path',{d:'M11 9L8 1.8 16 5 20 .6 24 5 32 1.8 29 9Z',fill:face,stroke:'#6d460c',strokeWidth:1.2,strokeLinejoin:'round'}),
      h('rect',{x:1,y:7,width:38,height:24,rx:5,fill:face,stroke:'#0b201b',strokeWidth:1.8}),
      h('path',{d:'M3 23Q20 28 37 22V26Q37 29 33 29H7Q3 29 3 26Z',fill:gold?'#ee9d15':'#bdd7d2'}),
      h('path',{d:'M5 10H35',stroke:gold?'#fff4ad':'#fff',strokeWidth:2,strokeLinecap:'round'}),
      h('path',{d:'M7 9V29M33 9V29',stroke:ink,strokeWidth:2.5,opacity:.8}),
      h('path',{d:'M25 15a6.5 6.5 0 1 0 0 8',stroke:ink,fill:'none',strokeWidth:3.8,strokeLinecap:'round'}));
  }
  function Provider({club,db,children}){
    const value=useMemo(()=>{
      const map=club.captains||{};
      const role=id=>id&&Object.hasOwn(map,id)&&valid(map[id])?map[id]:undefined;
      return {club,db,role};
    },[club,db]);
    return h(Context.Provider,{value},children);
  }
  function useRoleLookup(){return useContext(Context)?.role;}
  function PlayerBadge({id}){return badge(useRoleLookup()?.(id));}
  const player=id=>id?h(PlayerBadge,{id}):null;
  const account=club=>badge(club?.owner?'owner':club?.manager?'manager':null,true);

  function OwnerControl({profile}){
    const context=useContext(Context);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    if(!context?.club.owner||context.club.frozen||!profile?.id||profile.status!=='approved')return null;
    const {db,club,role}=context;
    const selected=role(profile.id)==='owner';
    const label=selected?'הסרת סרט הזהב מהכרטיס':'זה הכרטיס שלי · שיוך סרט זהב';
    async function save(){
      if(busy)return;
      const prompt=selected?'להסיר את סרט הזהב מהכרטיס של '+profile.full_name+'?':
        'להציג את '+profile.full_name+' כמנהל האתר עם סרט זהב בקבוצה ״'+club.name+'״?'+
        (Object.values(club.captains||{}).includes('owner')?' הסרט יעבור מהכרטיס הקודם לכרטיס הזה.':'');
      if(!window.confirm(prompt+'\nהסימון גלוי לשחקנים ואינו משנה הרשאות.'))return;
      setBusy(true);setError('');
      try{
        const result=await db.rpc('set_owner_captain',{p_player:selected?null:profile.id});
        if(result.error)throw result.error;
        window.dispatchEvent(new Event('league-captains-changed'));
      }catch{setError('עדכון סרט הזהב לא אושר. רעננו את הכרטיס ונסו שוב.');}
      finally{setBusy(false);}
    }
    return h('div',{className:'yfc-captain-settings'},
      h('button',{type:'button',disabled:busy,onClick:save},badge('owner'),busy?'שומר…':label),
      error&&h('p',{role:'alert'},error));
  }

  return {Provider,OwnerControl,badge,account,player,useRoleLookup};
})();
