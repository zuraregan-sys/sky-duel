const MAIN = 'https://sky-duel.zuraregan.workers.dev';

export default {
  fetch(request) {
    const url = new URL(request.url);
    return Response.redirect(`${MAIN}${url.pathname}${url.search}`, 302);
  },
};
