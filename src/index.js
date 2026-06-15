import { Hono } from 'hono';
import { cors } from 'hono/cors';
import ipApi from './routes/ip-api.js';
import ipstack from './routes/ipstack.js';
import txt from './routes/txt.js';

const app = new Hono();

app.use(
  '/api/*',
  cors({
    origin: 'https://lab.qsim.top',
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'X-Delete-Token'],
  })
);

app.get('/health', (c) => c.json({ ok: true }));
app.route('/api/ip', ipApi);
app.route('/api/ip', ipstack);
app.route('/api/txt', txt);
app.route('/api/kv', txt);

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
