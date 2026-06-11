import { Hono } from 'hono';
import ipApi from './routes/ip-api.js';

const app = new Hono();

app.get('/health', (c) => c.json({ ok: true }));
app.route('/api/ip', ipApi);

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
