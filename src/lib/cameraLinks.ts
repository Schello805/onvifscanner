export type Point = { x: number; y: number; angle?: number; fov?: number; links?: Record<string, boolean> };
export type Pins = Record<string, Point>;

function inField(origin: Point, x: number, y: number) {
  if (origin.angle === undefined) return false;
  const bearing = Math.atan2(x-origin.x, origin.y-y) * 180 / Math.PI;
  return Math.hypot(x-origin.x, y-origin.y) <= 20 &&
    Math.abs(((bearing-origin.angle+540)%360+360)%360-180) <= (origin.fov ?? 90)/2;
}

function overlaps(first: Point, second: Point) {
  if (first.angle === undefined || second.angle === undefined) return false;
  for (const [origin, other] of [[first,second],[second,first]]) {
    for (const radius of [5,10,15,20]) {
      for (let step=-4; step<=4; step++) {
        const angle = ((origin.angle ?? 0) + step*(origin.fov ?? 90)/8)*Math.PI/180;
        const x = origin.x + radius*Math.sin(angle);
        const y = origin.y - radius*Math.cos(angle);
        if (x>=0 && x<=100 && y>=0 && y<=100 && inField(other,x,y)) return true;
      }
    }
  }
  return false;
}

export function connection(pins: Pins, first: string, second: string) {
  if (first === second) return 4;
  const from = pins[first], to = pins[second];
  if (!from || !to) return 0;
  const manual = from.links?.[second] ?? to.links?.[first];
  if (typeof manual === "boolean") return manual ? 3 : 0;
  const distance = Math.hypot(from.x-to.x,from.y-to.y);
  if (distance <= 40 && overlaps(from,to)) return 2;
  return distance <= 18 ? 1 : distance <= 42 ? 0.5 : 0;
}

export function setConnection(pins: Pins, first: string, second: string, value?: boolean) {
  const next = {...pins};
  for (const [id,other] of [[first,second],[second,first]]) {
    const links = {...pins[id].links};
    if (value === undefined) delete links[other];
    else links[other] = value;
    next[id] = {...pins[id],links};
  }
  return next;
}
