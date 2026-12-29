import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const root = path.join(process.cwd(), "data", "floorplan");
const manifest = path.join(root, "plan.json");
const headers = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"};

async function readPlan() {
  try { return JSON.parse(await fs.readFile(manifest, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {revision:"", image:"", pins:{}};
    throw error;
  }
}

export async function GET(request: Request) {
  const plan = await readPlan();
  const image = new URL(request.url).searchParams.get("image");
  if (image === null) return Response.json(plan, {headers});
  if (!image || image !== plan.image || !/^[a-f0-9-]+$/.test(image)) return new Response(null,{status:404});
  return new Response(new Uint8Array(await fs.readFile(path.join(root,image))), {
    headers:{...headers,"Content-Type":plan.type,"Content-Security-Policy":"default-src 'none'"},
  });
}

let queue = Promise.resolve();
export async function PUT(request: Request) {
  const size = Number(request.headers.get("content-length"));
  if (!size || size > 51 * 1024 ** 2) return new Response(null,{status:413});
  const form = await request.formData();
  const raw = String(form.get("pins"));
  if (raw.length > 200000) return new Response(null,{status:413});
  let pins;
  try { pins = JSON.parse(raw); } catch { return new Response(null,{status:400}); }
  if (!pins || typeof pins !== "object" || Array.isArray(pins) || !Object.values(pins).every(point =>
    point && typeof point === "object" && "x" in point && "y" in point &&
    [point.x,point.y].every(value => typeof value === "number" && value >= 0 && value <= 100) &&
    (!("angle" in point) || (typeof point.angle === "number" && point.angle >= 0 && point.angle <= 360)) &&
    (!("fov" in point) || (typeof point.fov === "number" && point.fov >= 10 && point.fov <= 180)) &&
    (!("links" in point) || (point.links && typeof point.links === "object" && !Array.isArray(point.links) &&
      Object.entries(point.links).every(([id,value]) => Object.hasOwn(pins,id) && typeof value === "boolean")))
  )) return new Response(null,{status:400});
  const file = form.get("image");
  if (file && (typeof file === "string" || file.size > 50 * 1024 ** 2 || !["image/jpeg","image/png","image/webp"].includes(file.type))) return new Response(null,{status:400});
  const task = queue.then(async () => {
    const old = await readPlan();
    if (form.get("revision") !== old.revision) return new Response(null,{status:409});
    const revision = randomUUID();
    const plan = {...old, revision, pins};
    await fs.mkdir(root,{recursive:true,mode:0o700});
    if (file && typeof file !== "string") {
      plan.type = file.type;
      plan.image = revision;
      await fs.writeFile(path.join(root,revision),new Uint8Array(await file.arrayBuffer()),{mode:0o600});
    } else if (form.has("remove")) plan.image = "";
    const temporary = manifest + ".tmp";
    await fs.writeFile(temporary,JSON.stringify(plan),{mode:0o600});
    await fs.rename(temporary,manifest);
    if (old.image && old.image !== plan.image) await fs.unlink(path.join(root,old.image)).catch(() => {});
    return Response.json(plan,{headers});
  });
  queue = task.then(() => {}, () => {});
  return task;
}
