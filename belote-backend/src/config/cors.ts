export function getCorsOrigins(): string[] | false {
  const configuredOrigins = process.env.CORS_ORIGIN
    ?.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (configuredOrigins?.length) return configuredOrigins;
  return (process.env.NODE_ENV ?? 'development') === 'development'
    ? ['http://localhost:5000', 'http://localhost:8080']
    : false;
}
