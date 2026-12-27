import { useEffect, useRef, useState } from "react";

type Position = {x:number; y:number};
const initial = {x:0,y:0,scale:1};
const clamp = (value:number,min:number,max:number) => Math.max(min, Math.min(value,max));

export function usePlanView(key:string) {
  const frame = useRef<HTMLDivElement>(null);
  const [view,setView] = useState(initial);
  const suppress = useRef(false);
  function zoom(factor:number, origin?:Position, destination?:Position) {
    const element = frame.current;
    if (!element) return;
    const {clientWidth:width,clientHeight:height} = element;
    const start = origin ?? {x:width/2,y:height/2};
    const end = destination ?? start;
    setView(previous => {
      const scale = clamp(previous.scale*factor,1,6);
      const ratio = scale/previous.scale;
      return {scale,x:clamp(end.x-(start.x-previous.x)*ratio,width*(1-scale),0),
        y:clamp(end.y-(start.y-previous.y)*ratio,height*(1-scale),0)};
    });
  }
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setView(initial);
    });
    observer.observe(element);
    const pointers = new Map<number,Position>();
    function point(event:MouseEvent) {
      const rect = element!.getBoundingClientRect();
      return {x:event.clientX-rect.left,y:event.clientY-rect.top};
    }
    function measure() {
      const [first,second=first] = Array.from(pointers.values());
      return {x:(first.x+second.x)/2,y:(first.y+second.y)/2,distance:Math.hypot(first.x-second.x,first.y-second.y)};
    }
    let distance = 0;
    function down(event:PointerEvent) {
      if (event.button !== 0) return;
      if (!pointers.size) { suppress.current=false; distance=0; }
      pointers.set(event.pointerId,point(event));
      if (pointers.size>1) suppress.current=true;
    }
    function move(event:PointerEvent) {
      if (!pointers.has(event.pointerId)) return;
      const before = measure();
      pointers.set(event.pointerId,point(event));
      const after = measure();
      distance += Math.hypot(after.x-before.x,after.y-before.y);
      if (distance>5) suppress.current=true;
      if (suppress.current) zoom(before.distance && after.distance ? after.distance/before.distance : 1,before,after);
    }
    function up(event:PointerEvent) { pointers.delete(event.pointerId); }
    function wheel(event:WheelEvent) {
      event.preventDefault();
      zoom(Math.exp(-event.deltaY*0.002),point(event));
    }
    element.addEventListener("wheel",wheel,{passive:false});
    element.addEventListener("pointerdown",down);
    window.addEventListener("pointermove",move);
    window.addEventListener("pointerup",up);
    window.addEventListener("pointercancel",up);
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel",wheel);
      element.removeEventListener("pointerdown",down);
      window.removeEventListener("pointermove",move);
      window.removeEventListener("pointerup",up);
      window.removeEventListener("pointercancel",up);
    };
  },[key]);
  return {frame,view,suppress,zoom,reset:()=>setView(initial)};
}
