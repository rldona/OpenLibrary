/**
 * Admin tools that run on the server (not over HTTP):
 *   set-password            creates or changes the password (reads OL_PASSWORD or prompts for it)
 *   backup <file.db>        consistent hot copy of the database
 *   check                   checks database integrity
 *   after-restore           after restoring a backup: verifies it and bumps the epoch (clients resync)
 *   status                  state summary
 *   demo-data [en|es]       loads sample locations, books and ebooks (only on an empty library)
 *   passkeys-reset          removes every passkey and recovery code: password-only sign-in again
 *   drive-fetch [file]      downloads a Google Drive backup (the newest by default) to DATA_DIR/restore.db
 *                           and the covers missing here; swapping it in is a separate step (runbook)
 *   translate-subjects es [--apply]
 *                           translates the books' subjects (genres) saved in English; a dry run unless --apply
 */
import readline from 'node:readline';
import { pickLang } from '@openlibrary/contracts';
import { loadConfig } from './config.js';
import { bumpEpoch, getMeta, openDb, type Db } from './db/client.js';
import { AuthService } from './auth/service.js';
import { PasskeyService } from './auth/passkeys.js';
import { CatalogService } from './catalog/service.js';
import { HttpError } from './errors.js';
import { tr } from './i18n.js';
import { loadDemo } from './demo.js';
import { dropPrivileges } from './privileges.js';
import { integrityOf, snapshot } from './backup.js';
import { DriveBackupService } from './drive/service.js';
import { DriveError } from './drive/client.js';
import { EbooksService } from './ebooks/service.js';
import { AssetService } from './assets/service.js';
import { retranslateSubjects } from './lookup/retranslate.js';

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void };
    const write = out._writeToOutput;
    out._writeToOutput = (s: string) => {
      if (s.startsWith(question)) write.call(rl, s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const integrity = (db: Db) => integrityOf(db.$client);

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  const config = loadConfig();
  dropPrivileges(config.dataDir);
  const db = openDb(config.dbPath);
  const auth = new AuthService(db, config.sessionTtlMs);

  switch (cmd) {
    case 'set-password': {
      let pw = process.env.OL_PASSWORD;
      if (!pw) {
        if (!process.stdin.isTTY) {
          console.error('No terminal: set OL_PASSWORD or run the command interactively (-it).');
          return 1;
        }
        pw = await askHidden('New password (min. 12 characters): ');
        const again = await askHidden('Repeat it: ');
        if (pw !== again) {
          console.error('The passwords do not match.');
          return 1;
        }
      }
      const existed = auth.isConfigured();
      try {
        await auth.setPassword(pw);
      } catch (e) {
        if (e instanceof HttpError) {
          console.error(tr('en')(e.key, e.params));
          return 1;
        }
        throw e;
      }
      console.log(
        existed
          ? 'Password changed. Every session and device has been signed out.'
          : 'Password created. You can sign in now.',
      );
      return 0;
    }
    case 'backup': {
      const out = args[0];
      if (!out) {
        console.error('Usage: backup <target-file.db>');
        return 1;
      }
      const bytes = await snapshot(db, out);
      const size = (bytes / 1024).toFixed(0);
      console.log(`Backup created: ${out} (${size} KB)`);
      return 0;
    }
    case 'check': {
      const r = integrity(db);
      console.log(`Integrity: ${r}`);
      return r === 'ok' ? 0 : 2;
    }
    case 'after-restore': {
      const r = integrity(db);
      if (r !== 'ok') {
        console.error(`The restored database is not consistent: ${r}`);
        return 2;
      }
      new CatalogService(db).reindexAll();
      const epoch = bumpEpoch(db);
      console.log(`Restore verified. New epoch ${epoch}: devices will perform a full resync.`);
      return 0;
    }
    case 'status': {
      console.log(
        JSON.stringify(
          {
            dataDir: config.dataDir,
            publicUrl: config.publicUrl.href,
            passwordConfigured: auth.isConfigured(),
            passkeys: new PasskeyService(db, config.passkeys).list().length,
            epoch: getMeta(db, 'epoch'),
            activeSessions: auth.listActive().length,
            integrity: integrity(db),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    case 'passkeys-reset': {
      const r = new PasskeyService(db, config.passkeys).reset();
      console.log(
        `Passkeys removed: ${r.passkeys}. Recovery codes removed: ${r.codes}. The password alone signs in again; register a new passkey from the web.`,
      );
      return 0;
    }
    case 'demo-data': {
      const lang = pickLang(args[0] ?? 'en');
      try {
        const ebooks = new EbooksService(db, new AssetService(db, config.assetsDir), null);
        // All or nothing: half a library could not be loaded again.
        const r = db.$client.transaction(() => loadDemo(new CatalogService(db), ebooks, lang))();
        console.log(
          `Sample data loaded (${lang}): ${r.locations} locations, ${r.books} books and ${r.ebooks} ebooks.`,
        );
        return 0;
      } catch (e) {
        console.error((e as Error).message);
        return 1;
      }
    }
    case 'drive-fetch': {
      const assets = new AssetService(db, config.assetsDir);
      const drive = new DriveBackupService(db, config, (id, size) => assets.pathOf(id, size));
      try {
        const r = await drive.fetchBackup(args[0]);
        console.log(
          `Downloaded ${r.file} to ${r.path} (integrity ok) and ${r.coversDownloaded} missing cover files.`,
        );
        console.log('Next: swap restore.db in as in "Restore" of the runbook, restart, then after-restore.');
        return 0;
      } catch (e) {
        console.error(
          e instanceof HttpError || e instanceof DriveError
            ? tr('en')(e.key, e.params)
            : (e as Error).message,
        );
        return 1;
      }
    }
    case 'translate-subjects': {
      if (args[0] !== 'es') {
        console.error('Usage: translate-subjects es [--apply]');
        return 1;
      }
      const apply = args.includes('--apply');
      const changes = retranslateSubjects(db, new CatalogService(db), 'es', apply);
      for (const c of changes) console.log(`${c.title}: ${c.before.join(', ')} -> ${c.after.join(', ')}`);
      console.log(
        apply
          ? `Translated the subjects of ${changes.length} books.`
          : `${changes.length} books would change. Dry run: nothing written; add --apply to save.`,
      );
      return 0;
    }
    default:
      console.log(
        'Commands: set-password | backup <file.db> | check | after-restore | status | demo-data [en|es] | passkeys-reset | drive-fetch [file] | translate-subjects es [--apply]',
      );
      return cmd ? 1 : 0;
  }
}

process.exitCode = await main();
