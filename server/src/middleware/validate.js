/**
 * validate({ body, query, params }) — parses with zod and stores results on req.valid.
 * (Express 5 makes req.query read-only, so we never mutate req.query/req.params.)
 */
export const validate = (schemas) => (req, _res, next) => {
  req.valid = {};
  for (const part of ['params', 'query', 'body']) {
    if (schemas[part]) req.valid[part] = schemas[part].parse(req[part] ?? {});
  }
  next();
};
