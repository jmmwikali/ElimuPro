export const ok = (res, data = null, status = 200, message, meta) => {
  const body = { success: true, data };
  if (message) body.message = message;
  if (meta) body.meta = meta;
  return res.status(status).json(body);
};

export const err = (res, message, status = 400, errors) => {
  const body = { success: false, message };
  if (errors && Object.keys(errors).length) body.errors = errors;
  return res.status(status).json(body);
};
