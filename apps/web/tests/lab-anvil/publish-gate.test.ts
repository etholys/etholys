import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isPrismaMigrationPath,
  evaluatePublishGateFromFiles,
} from '../../lib/lab-anvil/safety/publish-gate';

describe('isPrismaMigrationPath', () => {
  it('detects sql migrations under prisma/migrations', () => {
    assert.equal(
      isPrismaMigrationPath('apps/web/prisma/migrations/20260101_foo/migration.sql'),
      true,
    );
    assert.equal(isPrismaMigrationPath('apps/web/lib/foo.ts'), false);
  });
});

describe('evaluatePublishGateFromFiles', () => {
  it('blocks when verify not passed', () => {
    const gate = evaluatePublishGateFromFiles([], {
      isOwner: true,
      verifyPassed: false,
    });
    assert.equal(gate.ok, false);
    assert.ok(gate.blockedReasons.some((r) => /verify/i.test(r)));
  });

  it('allows with verify passed and no files', () => {
    const gate = evaluatePublishGateFromFiles([], {
      isOwner: true,
      verifyPassed: true,
    });
    assert.equal(gate.ok, true);
    assert.equal(gate.changedPaths.length, 0);
  });

  it('blocks .env in working copy', () => {
    const gate = evaluatePublishGateFromFiles([{ path: 'apps/web/.env' }], {
      isOwner: true,
      verifyPassed: true,
    });
    assert.equal(gate.ok, false);
  });

  it('blocks ANVIL-touched migrations without allowMigrations', () => {
    const gate = evaluatePublishGateFromFiles(
      [{ path: 'apps/web/prisma/migrations/x/migration.sql', updatedById: 'user1' }],
      { isOwner: true, verifyPassed: true, shipIncludesMigrations: false },
    );
    assert.equal(gate.ok, false);
  });

  it('blocks ANVIL-touched schema.prisma unless allowMigrations', () => {
    const files = [{ path: 'apps/web/prisma/schema.prisma', updatedById: 'anvil' }];
    assert.equal(
      evaluatePublishGateFromFiles(files, { isOwner: true, verifyPassed: true }).ok,
      false,
    );
    const allowed = evaluatePublishGateFromFiles(files, {
      isOwner: true,
      verifyPassed: true,
      shipIncludesMigrations: true,
    });
    assert.equal(allowed.ok, true);
    assert.ok(allowed.warnings.length > 0);
  });
});