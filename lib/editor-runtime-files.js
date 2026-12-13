'use strict';

// Order is significant: these classic scripts used to be separate inline blocks in elan-editor.html.
// Keep each file separate at runtime so top-level declarations retain their original global-script scope.
module.exports = Object.freeze([
  '00-editor-core.js',
  '01-section-campaign.js',
  '02-section-panel.js',
  '03-section-manual-sidebar.js',
  '04-section-add-actions.js',
  '05-perfume-manual-selection.js',
  '06-brand-create.js',
  '07-vertical-text-position.js',
  '08-perfume-panel.js',
  '09-panel-style.js',
  '10-clean-panel-copy.js',
  '11-sidebar-menu-tweaks.js',
  '12-selection-label.js',
  '13-taxonomy-panel.js',
  '14-store-panel.js',
  '15-cloud-library.js',
  '16-media-source-picker.js',
  '17-live-editor-bridge.js'
]);
