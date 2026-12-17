/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ai_chatCompletions from "../ai/chatCompletions.js";
import type * as ai_jsonSchema from "../ai/jsonSchema.js";
import type * as ai_models from "../ai/models.js";
import type * as ai_provider from "../ai/provider.js";
import type * as ai_spending from "../ai/spending.js";
import type * as ai_spendingLedger from "../ai/spendingLedger.js";
import type * as ai_types from "../ai/types.js";
import type * as ask from "../ask.js";
import type * as askQuery from "../askQuery.js";
import type * as askRelease from "../askRelease.js";
import type * as auth from "../auth.js";
import type * as auth_authorization from "../auth/authorization.js";
import type * as auth_users from "../auth/users.js";
import type * as civicContext from "../civicContext.js";
import type * as crons from "../crons.js";
import type * as email_agentmail from "../email/agentmail.js";
import type * as email_alertEmails from "../email/alertEmails.js";
import type * as email_alertRuns from "../email/alertRuns.js";
import type * as email_alerts from "../email/alerts.js";
import type * as email_inbound from "../email/inbound.js";
import type * as email_inboundMail from "../email/inboundMail.js";
import type * as email_management from "../email/management.js";
import type * as email_matterFollows from "../email/matterFollows.js";
import type * as email_matterPublic from "../email/matterPublic.js";
import type * as email_released from "../email/released.js";
import type * as email_releasedTemplate from "../email/releasedTemplate.js";
import type * as email_retention from "../email/retention.js";
import type * as email_secrets from "../email/secrets.js";
import type * as email_subscriptions from "../email/subscriptions.js";
import type * as email_templates from "../email/templates.js";
import type * as http from "../http.js";
import type * as lib_askEvidence from "../lib/askEvidence.js";
import type * as lib_hashing from "../lib/hashing.js";
import type * as parishReference from "../parishReference.js";
import type * as pipeline_archive from "../pipeline/archive.js";
import type * as pipeline_backfill from "../pipeline/backfill.js";
import type * as pipeline_catalog from "../pipeline/catalog.js";
import type * as pipeline_checks from "../pipeline/checks.js";
import type * as pipeline_coverage_boarddocs from "../pipeline/coverage/boarddocs.js";
import type * as pipeline_coverage_boarddocsHtml from "../pipeline/coverage/boarddocsHtml.js";
import type * as pipeline_coverage_capital from "../pipeline/coverage/capital.js";
import type * as pipeline_coverage_capitalDiscover from "../pipeline/coverage/capitalDiscover.js";
import type * as pipeline_coverage_councilAgenda from "../pipeline/coverage/councilAgenda.js";
import type * as pipeline_coverage_diligent from "../pipeline/coverage/diligent.js";
import type * as pipeline_coverage_diligentDiscovery from "../pipeline/coverage/diligentDiscovery.js";
import type * as pipeline_coverage_diligentHtml from "../pipeline/coverage/diligentHtml.js";
import type * as pipeline_coverage_north from "../pipeline/coverage/north.js";
import type * as pipeline_coverage_northDiscovery from "../pipeline/coverage/northDiscovery.js";
import type * as pipeline_coverage_northSchools from "../pipeline/coverage/northSchools.js";
import type * as pipeline_coverage_notices from "../pipeline/coverage/notices.js";
import type * as pipeline_coverage_noticesDiscovery from "../pipeline/coverage/noticesDiscovery.js";
import type * as pipeline_coverage_river from "../pipeline/coverage/river.js";
import type * as pipeline_coverage_riverDirectory from "../pipeline/coverage/riverDirectory.js";
import type * as pipeline_coverage_riverDiscovery from "../pipeline/coverage/riverDiscovery.js";
import type * as pipeline_coverage_riverDistricts from "../pipeline/coverage/riverDistricts.js";
import type * as pipeline_coverage_riverFetch from "../pipeline/coverage/riverFetch.js";
import type * as pipeline_coverage_riverGranicus from "../pipeline/coverage/riverGranicus.js";
import type * as pipeline_coverage_riverHtml from "../pipeline/coverage/riverHtml.js";
import type * as pipeline_coverage_riverMeetings from "../pipeline/coverage/riverMeetings.js";
import type * as pipeline_coverage_riverPorts from "../pipeline/coverage/riverPorts.js";
import type * as pipeline_coverage_riverSchools from "../pipeline/coverage/riverSchools.js";
import type * as pipeline_coverage_riverSources from "../pipeline/coverage/riverSources.js";
import type * as pipeline_coverage_schoolGaps from "../pipeline/coverage/schoolGaps.js";
import type * as pipeline_coverage_state from "../pipeline/coverage/state.js";
import type * as pipeline_coverage_stateOutcomes from "../pipeline/coverage/stateOutcomes.js";
import type * as pipeline_coverage_stateOutcomesDotd from "../pipeline/coverage/stateOutcomesDotd.js";
import type * as pipeline_coverage_stateOutcomesHtml from "../pipeline/coverage/stateOutcomesHtml.js";
import type * as pipeline_coverage_types from "../pipeline/coverage/types.js";
import type * as pipeline_coverage_utilityGaps from "../pipeline/coverage/utilityGaps.js";
import type * as pipeline_coverage_utilityGapsDiscovery from "../pipeline/coverage/utilityGapsDiscovery.js";
import type * as pipeline_coverage_west from "../pipeline/coverage/west.js";
import type * as pipeline_coverage_westAdapters from "../pipeline/coverage/westAdapters.js";
import type * as pipeline_coverage_westGaps from "../pipeline/coverage/westGaps.js";
import type * as pipeline_delivery from "../pipeline/delivery.js";
import type * as pipeline_deliveryHistory from "../pipeline/deliveryHistory.js";
import type * as pipeline_discovery from "../pipeline/discovery.js";
import type * as pipeline_followups from "../pipeline/followups.js";
import type * as pipeline_handoff from "../pipeline/handoff.js";
import type * as pipeline_handoffRecords from "../pipeline/handoffRecords.js";
import type * as pipeline_handoffSchema from "../pipeline/handoffSchema.js";
import type * as pipeline_history from "../pipeline/history.js";
import type * as pipeline_historyLegacy from "../pipeline/historyLegacy.js";
import type * as pipeline_historyLegacyProof from "../pipeline/historyLegacyProof.js";
import type * as pipeline_historyLegacyReview from "../pipeline/historyLegacyReview.js";
import type * as pipeline_historyLocal from "../pipeline/historyLocal.js";
import type * as pipeline_historyLocalMatch from "../pipeline/historyLocalMatch.js";
import type * as pipeline_historyLocalParish from "../pipeline/historyLocalParish.js";
import type * as pipeline_historyLocalRecords from "../pipeline/historyLocalRecords.js";
import type * as pipeline_historyReview from "../pipeline/historyReview.js";
import type * as pipeline_historySchema from "../pipeline/historySchema.js";
import type * as pipeline_historyViews from "../pipeline/historyViews.js";
import type * as pipeline_launchScope from "../pipeline/launchScope.js";
import type * as pipeline_listingDates from "../pipeline/listingDates.js";
import type * as pipeline_listingDatesRows from "../pipeline/listingDatesRows.js";
import type * as pipeline_liveDelivery from "../pipeline/liveDelivery.js";
import type * as pipeline_liveDeliveryConsent from "../pipeline/liveDeliveryConsent.js";
import type * as pipeline_liveDeliveryPlan from "../pipeline/liveDeliveryPlan.js";
import type * as pipeline_liveDeliveryProof from "../pipeline/liveDeliveryProof.js";
import type * as pipeline_liveDeliverySchema from "../pipeline/liveDeliverySchema.js";
import type * as pipeline_matterCommission from "../pipeline/matterCommission.js";
import type * as pipeline_matterEvidence from "../pipeline/matterEvidence.js";
import type * as pipeline_matterLinks from "../pipeline/matterLinks.js";
import type * as pipeline_matterVotes from "../pipeline/matterVotes.js";
import type * as pipeline_modelCalls from "../pipeline/modelCalls.js";
import type * as pipeline_modelCharges from "../pipeline/modelCharges.js";
import type * as pipeline_modelLedger from "../pipeline/modelLedger.js";
import type * as pipeline_modelPrivacy from "../pipeline/modelPrivacy.js";
import type * as pipeline_modelProjection from "../pipeline/modelProjection.js";
import type * as pipeline_modelSchema from "../pipeline/modelSchema.js";
import type * as pipeline_models from "../pipeline/models.js";
import type * as pipeline_monitor from "../pipeline/monitor.js";
import type * as pipeline_packets from "../pipeline/packets.js";
import type * as pipeline_policy from "../pipeline/policy.js";
import type * as pipeline_presentation from "../pipeline/presentation.js";
import type * as pipeline_preview from "../pipeline/preview.js";
import type * as pipeline_progress from "../pipeline/progress.js";
import type * as pipeline_publicCoverage from "../pipeline/publicCoverage.js";
import type * as pipeline_queue from "../pipeline/queue.js";
import type * as pipeline_reading from "../pipeline/reading.js";
import type * as pipeline_readingAmendments from "../pipeline/readingAmendments.js";
import type * as pipeline_readingHtml from "../pipeline/readingHtml.js";
import type * as pipeline_readingOcr from "../pipeline/readingOcr.js";
import type * as pipeline_readingScan from "../pipeline/readingScan.js";
import type * as pipeline_readingWord from "../pipeline/readingWord.js";
import type * as pipeline_release from "../pipeline/release.js";
import type * as pipeline_releaseBuild from "../pipeline/releaseBuild.js";
import type * as pipeline_releaseHistory from "../pipeline/releaseHistory.js";
import type * as pipeline_releaseRead from "../pipeline/releaseRead.js";
import type * as pipeline_releaseSchema from "../pipeline/releaseSchema.js";
import type * as pipeline_released from "../pipeline/released.js";
import type * as pipeline_results from "../pipeline/results.js";
import type * as pipeline_reviewVersion from "../pipeline/reviewVersion.js";
import type * as pipeline_segments from "../pipeline/segments.js";
import type * as pipeline_segmentsBond from "../pipeline/segmentsBond.js";
import type * as pipeline_segmentsBossier from "../pipeline/segmentsBossier.js";
import type * as pipeline_segmentsDocket from "../pipeline/segmentsDocket.js";
import type * as pipeline_segmentsOutline from "../pipeline/segmentsOutline.js";
import type * as pipeline_segmentsPlanning from "../pipeline/segmentsPlanning.js";
import type * as pipeline_segmentsReports from "../pipeline/segmentsReports.js";
import type * as pipeline_segmentsSensitive from "../pipeline/segmentsSensitive.js";
import type * as pipeline_segmentsWeb from "../pipeline/segmentsWeb.js";
import type * as pipeline_tables from "../pipeline/tables.js";
import type * as pipeline_work from "../pipeline/work.js";
import type * as pipeline_worker from "../pipeline/worker.js";
import type * as receipts_budgetRepair from "../receipts/budgetRepair.js";
import type * as receipts_extractionPrompt from "../receipts/extractionPrompt.js";
import type * as receipts_heat from "../receipts/heat.js";
import type * as receipts_locators from "../receipts/locators.js";
import type * as receipts_money from "../receipts/money.js";
import type * as receipts_pipeline from "../receipts/pipeline.js";
import type * as receipts_public from "../receipts/public.js";
import type * as receipts_quotes from "../receipts/quotes.js";
import type * as receipts_ranking from "../receipts/ranking.js";
import type * as receipts_reviewPrompt from "../receipts/reviewPrompt.js";
import type * as receipts_smoke from "../receipts/smoke.js";
import type * as receipts_smokeFixture from "../receipts/smokeFixture.js";
import type * as receipts_statements from "../receipts/statements.js";
import type * as receipts_store from "../receipts/store.js";
import type * as receipts_triageGate from "../receipts/triageGate.js";
import type * as receipts_validation from "../receipts/validation.js";
import type * as sourceReports_reports from "../sourceReports/reports.js";
import type * as sources_adapters from "../sources/adapters.js";
import type * as sources_fetchNode from "../sources/fetchNode.js";
import type * as sources_firecrawlLedger from "../sources/firecrawlLedger.js";
import type * as sources_http from "../sources/http.js";
import type * as sources_owner from "../sources/owner.js";
import type * as sources_pdfText from "../sources/pdfText.js";
import type * as sources_registry from "../sources/registry.js";
import type * as sources_run from "../sources/run.js";
import type * as sources_store from "../sources/store.js";
import type * as sources_textConstants from "../sources/textConstants.js";
import type * as studio from "../studio.js";
import type * as trackerLifecycle from "../trackerLifecycle.js";
import type * as trackerLinks from "../trackerLinks.js";
import type * as trackerStats from "../trackerStats.js";
import type * as trackers from "../trackers.js";
import type * as validators from "../validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "ai/chatCompletions": typeof ai_chatCompletions;
  "ai/jsonSchema": typeof ai_jsonSchema;
  "ai/models": typeof ai_models;
  "ai/provider": typeof ai_provider;
  "ai/spending": typeof ai_spending;
  "ai/spendingLedger": typeof ai_spendingLedger;
  "ai/types": typeof ai_types;
  ask: typeof ask;
  askQuery: typeof askQuery;
  askRelease: typeof askRelease;
  auth: typeof auth;
  "auth/authorization": typeof auth_authorization;
  "auth/users": typeof auth_users;
  civicContext: typeof civicContext;
  crons: typeof crons;
  "email/agentmail": typeof email_agentmail;
  "email/alertEmails": typeof email_alertEmails;
  "email/alertRuns": typeof email_alertRuns;
  "email/alerts": typeof email_alerts;
  "email/inbound": typeof email_inbound;
  "email/inboundMail": typeof email_inboundMail;
  "email/management": typeof email_management;
  "email/matterFollows": typeof email_matterFollows;
  "email/matterPublic": typeof email_matterPublic;
  "email/released": typeof email_released;
  "email/releasedTemplate": typeof email_releasedTemplate;
  "email/retention": typeof email_retention;
  "email/secrets": typeof email_secrets;
  "email/subscriptions": typeof email_subscriptions;
  "email/templates": typeof email_templates;
  http: typeof http;
  "lib/askEvidence": typeof lib_askEvidence;
  "lib/hashing": typeof lib_hashing;
  parishReference: typeof parishReference;
  "pipeline/archive": typeof pipeline_archive;
  "pipeline/backfill": typeof pipeline_backfill;
  "pipeline/catalog": typeof pipeline_catalog;
  "pipeline/checks": typeof pipeline_checks;
  "pipeline/coverage/boarddocs": typeof pipeline_coverage_boarddocs;
  "pipeline/coverage/boarddocsHtml": typeof pipeline_coverage_boarddocsHtml;
  "pipeline/coverage/capital": typeof pipeline_coverage_capital;
  "pipeline/coverage/capitalDiscover": typeof pipeline_coverage_capitalDiscover;
  "pipeline/coverage/councilAgenda": typeof pipeline_coverage_councilAgenda;
  "pipeline/coverage/diligent": typeof pipeline_coverage_diligent;
  "pipeline/coverage/diligentDiscovery": typeof pipeline_coverage_diligentDiscovery;
  "pipeline/coverage/diligentHtml": typeof pipeline_coverage_diligentHtml;
  "pipeline/coverage/north": typeof pipeline_coverage_north;
  "pipeline/coverage/northDiscovery": typeof pipeline_coverage_northDiscovery;
  "pipeline/coverage/northSchools": typeof pipeline_coverage_northSchools;
  "pipeline/coverage/notices": typeof pipeline_coverage_notices;
  "pipeline/coverage/noticesDiscovery": typeof pipeline_coverage_noticesDiscovery;
  "pipeline/coverage/river": typeof pipeline_coverage_river;
  "pipeline/coverage/riverDirectory": typeof pipeline_coverage_riverDirectory;
  "pipeline/coverage/riverDiscovery": typeof pipeline_coverage_riverDiscovery;
  "pipeline/coverage/riverDistricts": typeof pipeline_coverage_riverDistricts;
  "pipeline/coverage/riverFetch": typeof pipeline_coverage_riverFetch;
  "pipeline/coverage/riverGranicus": typeof pipeline_coverage_riverGranicus;
  "pipeline/coverage/riverHtml": typeof pipeline_coverage_riverHtml;
  "pipeline/coverage/riverMeetings": typeof pipeline_coverage_riverMeetings;
  "pipeline/coverage/riverPorts": typeof pipeline_coverage_riverPorts;
  "pipeline/coverage/riverSchools": typeof pipeline_coverage_riverSchools;
  "pipeline/coverage/riverSources": typeof pipeline_coverage_riverSources;
  "pipeline/coverage/schoolGaps": typeof pipeline_coverage_schoolGaps;
  "pipeline/coverage/state": typeof pipeline_coverage_state;
  "pipeline/coverage/stateOutcomes": typeof pipeline_coverage_stateOutcomes;
  "pipeline/coverage/stateOutcomesDotd": typeof pipeline_coverage_stateOutcomesDotd;
  "pipeline/coverage/stateOutcomesHtml": typeof pipeline_coverage_stateOutcomesHtml;
  "pipeline/coverage/types": typeof pipeline_coverage_types;
  "pipeline/coverage/utilityGaps": typeof pipeline_coverage_utilityGaps;
  "pipeline/coverage/utilityGapsDiscovery": typeof pipeline_coverage_utilityGapsDiscovery;
  "pipeline/coverage/west": typeof pipeline_coverage_west;
  "pipeline/coverage/westAdapters": typeof pipeline_coverage_westAdapters;
  "pipeline/coverage/westGaps": typeof pipeline_coverage_westGaps;
  "pipeline/delivery": typeof pipeline_delivery;
  "pipeline/deliveryHistory": typeof pipeline_deliveryHistory;
  "pipeline/discovery": typeof pipeline_discovery;
  "pipeline/followups": typeof pipeline_followups;
  "pipeline/handoff": typeof pipeline_handoff;
  "pipeline/handoffRecords": typeof pipeline_handoffRecords;
  "pipeline/handoffSchema": typeof pipeline_handoffSchema;
  "pipeline/history": typeof pipeline_history;
  "pipeline/historyLegacy": typeof pipeline_historyLegacy;
  "pipeline/historyLegacyProof": typeof pipeline_historyLegacyProof;
  "pipeline/historyLegacyReview": typeof pipeline_historyLegacyReview;
  "pipeline/historyLocal": typeof pipeline_historyLocal;
  "pipeline/historyLocalMatch": typeof pipeline_historyLocalMatch;
  "pipeline/historyLocalParish": typeof pipeline_historyLocalParish;
  "pipeline/historyLocalRecords": typeof pipeline_historyLocalRecords;
  "pipeline/historyReview": typeof pipeline_historyReview;
  "pipeline/historySchema": typeof pipeline_historySchema;
  "pipeline/historyViews": typeof pipeline_historyViews;
  "pipeline/launchScope": typeof pipeline_launchScope;
  "pipeline/listingDates": typeof pipeline_listingDates;
  "pipeline/listingDatesRows": typeof pipeline_listingDatesRows;
  "pipeline/liveDelivery": typeof pipeline_liveDelivery;
  "pipeline/liveDeliveryConsent": typeof pipeline_liveDeliveryConsent;
  "pipeline/liveDeliveryPlan": typeof pipeline_liveDeliveryPlan;
  "pipeline/liveDeliveryProof": typeof pipeline_liveDeliveryProof;
  "pipeline/liveDeliverySchema": typeof pipeline_liveDeliverySchema;
  "pipeline/matterCommission": typeof pipeline_matterCommission;
  "pipeline/matterEvidence": typeof pipeline_matterEvidence;
  "pipeline/matterLinks": typeof pipeline_matterLinks;
  "pipeline/matterVotes": typeof pipeline_matterVotes;
  "pipeline/modelCalls": typeof pipeline_modelCalls;
  "pipeline/modelCharges": typeof pipeline_modelCharges;
  "pipeline/modelLedger": typeof pipeline_modelLedger;
  "pipeline/modelPrivacy": typeof pipeline_modelPrivacy;
  "pipeline/modelProjection": typeof pipeline_modelProjection;
  "pipeline/modelSchema": typeof pipeline_modelSchema;
  "pipeline/models": typeof pipeline_models;
  "pipeline/monitor": typeof pipeline_monitor;
  "pipeline/packets": typeof pipeline_packets;
  "pipeline/policy": typeof pipeline_policy;
  "pipeline/presentation": typeof pipeline_presentation;
  "pipeline/preview": typeof pipeline_preview;
  "pipeline/progress": typeof pipeline_progress;
  "pipeline/publicCoverage": typeof pipeline_publicCoverage;
  "pipeline/queue": typeof pipeline_queue;
  "pipeline/reading": typeof pipeline_reading;
  "pipeline/readingAmendments": typeof pipeline_readingAmendments;
  "pipeline/readingHtml": typeof pipeline_readingHtml;
  "pipeline/readingOcr": typeof pipeline_readingOcr;
  "pipeline/readingScan": typeof pipeline_readingScan;
  "pipeline/readingWord": typeof pipeline_readingWord;
  "pipeline/release": typeof pipeline_release;
  "pipeline/releaseBuild": typeof pipeline_releaseBuild;
  "pipeline/releaseHistory": typeof pipeline_releaseHistory;
  "pipeline/releaseRead": typeof pipeline_releaseRead;
  "pipeline/releaseSchema": typeof pipeline_releaseSchema;
  "pipeline/released": typeof pipeline_released;
  "pipeline/results": typeof pipeline_results;
  "pipeline/reviewVersion": typeof pipeline_reviewVersion;
  "pipeline/segments": typeof pipeline_segments;
  "pipeline/segmentsBond": typeof pipeline_segmentsBond;
  "pipeline/segmentsBossier": typeof pipeline_segmentsBossier;
  "pipeline/segmentsDocket": typeof pipeline_segmentsDocket;
  "pipeline/segmentsOutline": typeof pipeline_segmentsOutline;
  "pipeline/segmentsPlanning": typeof pipeline_segmentsPlanning;
  "pipeline/segmentsReports": typeof pipeline_segmentsReports;
  "pipeline/segmentsSensitive": typeof pipeline_segmentsSensitive;
  "pipeline/segmentsWeb": typeof pipeline_segmentsWeb;
  "pipeline/tables": typeof pipeline_tables;
  "pipeline/work": typeof pipeline_work;
  "pipeline/worker": typeof pipeline_worker;
  "receipts/budgetRepair": typeof receipts_budgetRepair;
  "receipts/extractionPrompt": typeof receipts_extractionPrompt;
  "receipts/heat": typeof receipts_heat;
  "receipts/locators": typeof receipts_locators;
  "receipts/money": typeof receipts_money;
  "receipts/pipeline": typeof receipts_pipeline;
  "receipts/public": typeof receipts_public;
  "receipts/quotes": typeof receipts_quotes;
  "receipts/ranking": typeof receipts_ranking;
  "receipts/reviewPrompt": typeof receipts_reviewPrompt;
  "receipts/smoke": typeof receipts_smoke;
  "receipts/smokeFixture": typeof receipts_smokeFixture;
  "receipts/statements": typeof receipts_statements;
  "receipts/store": typeof receipts_store;
  "receipts/triageGate": typeof receipts_triageGate;
  "receipts/validation": typeof receipts_validation;
  "sourceReports/reports": typeof sourceReports_reports;
  "sources/adapters": typeof sources_adapters;
  "sources/fetchNode": typeof sources_fetchNode;
  "sources/firecrawlLedger": typeof sources_firecrawlLedger;
  "sources/http": typeof sources_http;
  "sources/owner": typeof sources_owner;
  "sources/pdfText": typeof sources_pdfText;
  "sources/registry": typeof sources_registry;
  "sources/run": typeof sources_run;
  "sources/store": typeof sources_store;
  "sources/textConstants": typeof sources_textConstants;
  studio: typeof studio;
  trackerLifecycle: typeof trackerLifecycle;
  trackerLinks: typeof trackerLinks;
  trackerStats: typeof trackerStats;
  trackers: typeof trackers;
  validators: typeof validators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/core/_generated/component.js").ComponentApi<"auth">;
  oauthGoogle: import("@convex-dev/auth/providers/oauth/_generated/component.js").ComponentApi<"oauthGoogle">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  pipelinePool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"pipelinePool">;
  agentmail: import("@agentmail/convex/_generated/component.js").ComponentApi<"agentmail">;
};
