import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import router from "./routes";
import { logger } from "./lib/logger";
import { corsOptions, originGuard, rateLimits, safeErrorHandler, securityHeaders, sensitiveLimits } from "./lib/security";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
// Security (see lib/security.ts): headers on every response; cross-origin access only for
// listed addresses; changes must come from the app's own address (cross-site protection).
app.use(securityHeaders());
app.use(cors(corsOptions()));
app.use("/api", originGuard());
// The email upload route parses its own (larger) body; everything else keeps the 100 KB default.
const jsonBody = express.json();
app.use((req, res, next) => (req.method === "POST" && /^\/api\/orders\/[^/]+\/emails\/?$/.test(req.path) ? next() : jsonBody(req, res, next)));
app.use(express.urlencoded({ extended: true }));
app.use(
  clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
  })),
);

// Request limits per user (needs the Clerk session above), stricter for uploads, mailbox runs and admin changes.
app.use("/api", rateLimits.general, sensitiveLimits());
app.use("/api", router);
// Plain error messages for people; details only in the server log.
app.use(safeErrorHandler);

export default app;
