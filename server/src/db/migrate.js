import { getDb, closeDb } from './connection.js';

const cmd = process.argv[2] || 'latest';
const db = getDb();
try {
  if (cmd === 'latest') {
    const [batch, files] = await db.migrate.latest();
    console.log(files.length ? `Batch ${batch}: ${files.join(', ')}` : 'Already up to date');
  } else if (cmd === 'rollback') {
    const [batch, files] = await db.migrate.rollback();
    console.log(files.length ? `Rolled back batch ${batch}: ${files.join(', ')}` : 'Nothing to roll back');
  } else {
    console.error(`Unknown command: ${cmd}`);
    process.exitCode = 1;
  }
} finally {
  await closeDb();
}
