import webPush from "npm:web-push@3.6.7";
import { createPushHandler } from "./handler.ts";

Deno.serve(createPushHandler(
  (key) => Deno.env.get(key),
  fetch,
  webPush.generateRequestDetails,
));
