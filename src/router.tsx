import { createRouter } from "@tanstack/react-router";
import { AppErrorComponent } from "@/lib/error-component";
import { parseQuery, stringifyQuery } from "@/lib/nav/query";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    defaultErrorComponent: AppErrorComponent,
    parseSearch: parseQuery,
    stringifySearch: stringifyQuery,
  });
}
