import 'dotenv/config';
import app from './index.js';
import { env } from '../server/config/env.js';

app.listen(env.port, () => console.log(`ElimuNova API listening on ${env.port}`));
