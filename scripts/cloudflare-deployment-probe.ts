interface ProbeBindings {
  TARGET: Pick<Fetcher, "fetch">;
  TARGET_ORIGIN: string;
}

export default {
  fetch(request: Request, env: ProbeBindings) {
    const url = new URL(request.url);
    if (
      request.method !== "GET" ||
      (url.pathname !== "/api/health" && url.pathname !== "/api/library")
    ) {
      return new Response(null, { status: 404 });
    }

    const target = new URL(env.TARGET_ORIGIN);
    target.pathname = url.pathname;
    target.search = url.search;
    // Let the loopback verifier reject redirects without following them.
    return env.TARGET.fetch(target, { cache: "no-store", redirect: "manual" });
  },
} satisfies ExportedHandler<ProbeBindings>;
