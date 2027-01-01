import {mountWallUserControls} from './wall-user-controls.jsx';
import {reconcileSelection, sameUserFiles} from './user-plan';
import {mountBasketControls} from './basket-controls.jsx';
import {mountBatchFolder} from './batch-folder.jsx';
import {mountBundleReview} from './bundle-review.jsx';
import {mountPictureViewer} from './picture-viewer.jsx';
import {mountOperationCard} from './operation-card.jsx';
import {mountExecutionControls} from './execution-controls.jsx';
import {mountOrganizedCopies} from './organized-cards.jsx';
import {mountOrganizedNavigation} from './organized-navigation.jsx';
import {mountExecutionPreview, verifyCopyPreview, verifyTrashPreview} from './execution-preview.jsx';
import {mountDashboardScanStatus} from './dashboard-scan-status.jsx';
import {mountDashboardBackup} from './dashboard-backup.jsx';
import {mountDashboardCatalog} from './dashboard-catalog.jsx';
import {mountDashboardFolders} from './dashboard-folders.jsx';
import {mountReportClassification} from './report-classification.jsx';
import {mountReportDialog} from './report-dialog.jsx';
import {mountCenterNavigation} from './center-navigation.jsx';
import {mountCenterDetail} from './center-detail.jsx';
import {mountCenterReview} from './center-review.jsx';
import {mountCenterGallery} from './center-gallery.jsx';
import './issue-list.jsx';
import {createManagementFolderBrowser} from './folder-browser.jsx';
import {mountDuplicateReview} from './duplicate-review.jsx';

import {mountStoragePanel} from './storage-panel.jsx';

import {mountQuickSettings} from './quick-settings.jsx';
import {mountTargetEditor} from './target-editor.jsx';
import {mountWorkspaceControls} from './workspace-controls.jsx';
import {mountWorkspaceMedia} from './workspace-media.jsx';

import {mountUserWorkspace} from './user-workspace.jsx';

globalThis.mountCenterNavigation = mountCenterNavigation;
globalThis.mountCenterDetail = mountCenterDetail;
globalThis.mountCenterReview = mountCenterReview;
globalThis.mountCenterGallery = mountCenterGallery;
globalThis.createManagementFolderBrowser = createManagementFolderBrowser;
globalThis.mountUserWorkspace = mountUserWorkspace;
globalThis.mountQuickSettings = mountQuickSettings;
globalThis.mountTargetEditor = mountTargetEditor;
globalThis.mountWorkspaceControls = mountWorkspaceControls;
globalThis.mountWorkspaceMedia = mountWorkspaceMedia;
globalThis.mountStoragePanel = mountStoragePanel;
globalThis.mountDuplicateReview = mountDuplicateReview;

globalThis.mountReportDialog = mountReportDialog;
globalThis.mountReportClassification = mountReportClassification;
globalThis.mountDashboardFolders = mountDashboardFolders;
globalThis.mountDashboardCatalog = mountDashboardCatalog;
globalThis.mountDashboardBackup = mountDashboardBackup;
globalThis.mountDashboardScanStatus = mountDashboardScanStatus;

globalThis.mountExecutionPreview = mountExecutionPreview;
globalThis.verifyCopyPreview = verifyCopyPreview;
globalThis.verifyTrashPreview = verifyTrashPreview;

globalThis.mountOrganizedNavigation = mountOrganizedNavigation;

globalThis.mountOrganizedCopies = mountOrganizedCopies;

globalThis.mountExecutionControls = mountExecutionControls;

globalThis.mountOperationCard = mountOperationCard;

globalThis.mountBatchFolder = mountBatchFolder;
globalThis.mountBundleReview = mountBundleReview;
globalThis.mountPictureViewer = mountPictureViewer;

globalThis.mountBasketControls = mountBasketControls;

globalThis.mountWallUserControls = mountWallUserControls;
globalThis.wallUserPlan = {reconcileSelection, sameUserFiles};
