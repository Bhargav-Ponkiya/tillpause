import { compose } from './docker.ts';

process.exit(compose(process.argv.slice(2)).status ?? 1);
