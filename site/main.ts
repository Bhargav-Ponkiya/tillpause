import '@fontsource-variable/schibsted-grotesk/wght.css';
import '@fontsource-variable/spline-sans-mono/wght.css';
import './style.css';
import results from '../results/messages-gemini.json' with { type: 'json' };
import { startPlayer } from './player.ts';
import recordings from './recordings.json' with { type: 'json' };
import { startTests } from './tests-shown.ts';
import { startRules } from './try-rules.ts';

startPlayer(recordings);
startRules();
startTests(results);
