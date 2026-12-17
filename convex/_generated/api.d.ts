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
import type * as email_retention from "../email/retention.js";
import type * as email_secrets from "../email/secrets.js";
import type * as email_subscriptions from "../email/subscriptions.js";
import type * as email_templates from "../email/templates.js";
import type * as http from "../http.js";
import type * as lib_hashing from "../lib/hashing.js";
import type * as parishReference from "../parishReference.js";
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
  "email/retention": typeof email_retention;
  "email/secrets": typeof email_secrets;
  "email/subscriptions": typeof email_subscriptions;
  "email/templates": typeof email_templates;
  http: typeof http;
  "lib/hashing": typeof lib_hashing;
  parishReference: typeof parishReference;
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
  agentmail: import("@agentmail/convex/_generated/component.js").ComponentApi<"agentmail">;
};
