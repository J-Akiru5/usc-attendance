#!/usr/bin/env node
/**
 * Version agreement check. It does not create tags or releases.
 *
 *   node scripts/release-check.mjs
 *   node scripts/release-check.mjs --tag v0.9.0-rc.1
 *
 * Checks:
 *   - VERSION and package.json agree;
 *   - a supplied tag matches the version;
 *   - CHANGELOG.md has a section for that version (or Unreleased while the
 *     candidate is not published).
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const versionFile = path.join(root, 'VERSION')
const packageFile = path.join(root, 'package.json')
const changelogFile = path.join(root, 'CHANGELOG.md')

function fail(message) {
  console.error(`release-check: ${message}`)
  process.exitCode = 1
}

if (!fs.existsSync(versionFile)) fail('VERSION is missing')
if (!fs.existsSync(packageFile)) fail('package.json is missing')
if (!fs.existsSync(changelogFile)) fail('CHANGELOG.md is missing')
if (process.exitCode) process.exit()

const version = fs.readFileSync(versionFile, 'utf8').trim()
const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
const changelog = fs.readFileSync(changelogFile, 'utf8')

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail(`VERSION is not SemVer: ${JSON.stringify(version)}`)
}
if (pkg.version !== version) {
  fail(`package.json version ${JSON.stringify(pkg.version)} does not match VERSION ${JSON.stringify(version)}`)
}

const tagIndex = process.argv.indexOf('--tag')
if (tagIndex >= 0) {
  const tag = process.argv[tagIndex + 1] ?? ''
  if (tag !== `v${version}`) {
    fail(`tag ${JSON.stringify(tag)} does not match v${version}`)
  }
}

const hasSection = changelog.includes(`## [${version}]`) || changelog.includes(`## ${version}`)
const hasUnreleased = changelog.includes('## [Unreleased]') || changelog.includes('## Unreleased')
if (!hasSection && !hasUnreleased) {
  fail(`CHANGELOG.md has no section for ${version} and no Unreleased section`)
}

if (process.exitCode) {
  console.error('release-check: FAILED')
} else {
  console.log(`release-check: OK ${version}`)
  if (version.startsWith('0.')) {
    console.log('release-check: 0.x candidate; 1.0.0 still requires written Campus Administrator approval.')
  }
}
