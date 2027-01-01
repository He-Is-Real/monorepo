/**
 * Copies dev's newest saved AI check configuration into ai-config.json in a folder outside this public
 * repository (README.md, "The private files"), so that the next upload and reset keep it. Dev's
 * database is only read. A developer runs it, signed in with gcloud ADC, with the dev cluster's kubectl
 * context:
 *
 *   pnpm nx run dev-seed:save-config --dir <folder>
 */
import { devDatabaseViewer } from '../dev-viewer';
import { PRIVATE_FILES } from '../app/private/files';
import { privateFolder, runPrivateCommand } from './folder';
import { saveNewestConfig } from './newest-config';

runPrivateCommand('save-config', async () => {
  const dir = privateFolder();
  const { db, close } = await devDatabaseViewer();
  try {
    const version = await saveNewestConfig(db, dir);
    console.log(`${PRIVATE_FILES.aiConfig}: dev's version ${version} written`);
  } finally {
    await close();
  }
});
