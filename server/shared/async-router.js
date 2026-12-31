import express from "express";

const ROUTE_METHODS = ["get", "post", "put", "delete"];

/**
 * Express 4 ignores the promise an async handler returns, so a rejection
 * becomes an unhandled rejection and terminates the whole Node process. This
 * router forwards rejections to the app's error middleware instead.
 */
export function createAsyncRouter() {
  const router = express.Router();
  for (const method of ROUTE_METHODS) {
    const register = router[method].bind(router);
    router[method] = (routePath, handler) =>
      register(routePath, (req, res, next) =>
        Promise.resolve()
          .then(() => handler(req, res, next))
          .catch(next),
      );
  }
  return router;
}
