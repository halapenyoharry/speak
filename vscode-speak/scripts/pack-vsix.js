#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function packVsix(outputPath) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const targetVsix = outputPath
    ? path.resolve(outputPath)
    : path.join(ROOT, 'dist', `${pkg.name}-${pkg.version}.vsix`);

  fs.mkdirSync(path.dirname(targetVsix), { recursive: true });

  const contentTypesXml = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension=".json" ContentType="application/json"/>',
    '  <Default Extension=".js" ContentType="application/javascript"/>',
    '  <Default Extension=".md" ContentType="text/markdown"/>',
    '  <Default Extension=".png" ContentType="image/png"/>',
    '  <Default Extension=".vsixmanifest" ContentType="text/xml"/>',
    '</Types>',
    ''
  ].join('\n');

  const categories = Array.isArray(pkg.categories) && pkg.categories.length
    ? pkg.categories.join(',')
    : 'Other';
  const engine = (pkg.engines && pkg.engines.vscode) || '^1.80.0';

  const manifestXml = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">',
    '  <Metadata>',
    `    <Identity Language="en-US" Id="${escapeXml(pkg.name)}" Version="${escapeXml(pkg.version)}" Publisher="${escapeXml(pkg.publisher)}" />`,
    `    <DisplayName>${escapeXml(pkg.displayName || pkg.name)}</DisplayName>`,
    `    <Description xml:space="preserve">${escapeXml(pkg.description || '')}</Description>`,
    '    <Tags>tts,speech,speak,kokoro</Tags>',
    `    <Categories>${escapeXml(categories)}</Categories>`,
    '    <GalleryFlags>Public</GalleryFlags>',
    '    <Properties>',
    `      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(engine)}" />`,
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />',
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />',
    '      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui,workspace" />',
    '      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />',
    '      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true" />',
    '      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />',
    '      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free" />',
    '    </Properties>',
    '    <Icon>extension/icon.png</Icon>',
    '  </Metadata>',
    '  <Installation>',
    '    <InstallationTarget Id="Microsoft.VisualStudio.Code" />',
    '  </Installation>',
    '  <Dependencies />',
    '  <Assets>',
    '    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />',
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />',
    '    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/icon.png" Addressable="true" />',
    '  </Assets>',
    '</PackageManifest>',
    ''
  ].join('\n');

  const filesToBundle = [
    'package.json',
    'extension.js',
    'README.md',
    'icon.png',
    'src/core.js'
  ];

  const pyScript = [
    'import json, sys, zipfile',
    'payload = json.loads(sys.stdin.read())',
    'with zipfile.ZipFile(payload["out"], "w", compression=zipfile.ZIP_DEFLATED) as zf:',
    '    zf.writestr("[Content_Types].xml", payload["content_types"])',
    '    zf.writestr("extension.vsixmanifest", payload["manifest"])',
    '    for item in payload["files"]:',
    '        zf.write(item["src"], item["arc"])'
  ].join('\n');

  const payload = JSON.stringify({
    out: targetVsix,
    content_types: contentTypesXml,
    manifest: manifestXml,
    files: filesToBundle.map((rel) => ({
      src: path.join(ROOT, rel),
      arc: `extension/${rel}`
    }))
  });

  execFileSync('python3', ['-c', pyScript], { input: payload, stdio: ['pipe', 'inherit', 'inherit'] });
  return targetVsix;
}

if (require.main === module) {
  const out = packVsix(process.argv[2]);
  console.log(out);
}

module.exports = { packVsix };
