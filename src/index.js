import { Hono } from 'hono';
import { cors } from 'hono/cors';
import ipApi from './routes/ip-api.js';
import ipstack from './routes/ipstack.js';

const app = new Hono();

app.use(
  '/api/*',
  cors({
    origin: 'https://lab.qsim.top',
    allowMethods: ['POST', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
  })
);

app.get('/health', (c) => c.json({ ok: true }));
app.route('/api/ip', ipApi);
app.route('/api/ip', ipstack);

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
