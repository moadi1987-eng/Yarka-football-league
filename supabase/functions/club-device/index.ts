import { createDeviceHandler } from "./handler.ts";

Deno.serve(createDeviceHandler((key) => Deno.env.get(key), fetch));
