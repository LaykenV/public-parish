import agentmail from '@agentmail/convex/convex.config'
import auth from '@convex-dev/auth/core/convex.config.js'
import oauth from '@convex-dev/auth/providers/oauth/convex.config.js'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import staticHosting from '@convex-dev/static-hosting/convex.config'
import workpool from '@convex-dev/workpool/convex.config'
import { v } from 'convex/values'
import { defineApp } from 'convex/server'

const app = defineApp({
  env: {
    AI_SPENDING_GUARD_ENABLED: v.optional(v.string()),
    MODEL_PRIMARY_ID: v.optional(v.string()),
    MODEL_STANDARD_ID: v.optional(v.string()),
    MODEL_REVIEW_ID: v.optional(v.string()),
    MODEL_DECISION_ID: v.optional(v.string()),
    GEMINI_API_KEY: v.optional(v.string()),
    OPENROUTER_API_KEY: v.optional(v.string()),
    MUSE_OPENROUTER_MODEL: v.optional(v.string()),
    DIRECT_OPENAI_FALLBACK_ENABLED: v.optional(v.string()),
    OPENAI_API_KEY: v.optional(v.string()),
    AUTH_PRIVATE_KEY: v.string(),
    AUTH_JWKS: v.string(),
    AUTH_GOOGLE_CLIENT_ID: v.string(),
    AUTH_GOOGLE_CLIENT_SECRET: v.string(),
    ADMIN_EMAIL: v.optional(v.string()),
    AGENTMAIL_API_KEY: v.string(),
    AGENTMAIL_WEBHOOK_SECRET: v.optional(v.string()),
    AGENTMAIL_UPDATES_INBOX_ID: v.optional(v.string()),
    AGENTMAIL_REPORTS_INBOX_ID: v.optional(v.string()),
    EMAIL_ADDRESS_HMAC_KEY: v.optional(v.string()),
    EMAIL_ENCRYPTION_KEY: v.optional(v.string()),
    FIRECRAWL_API_KEY: v.optional(v.string()),
    FIRECRAWL_MONTHLY_CREDIT_CAP: v.optional(v.string()),
    PIPELINE_SHADOW_ENABLED: v.optional(v.string()),
    PIPELINE_UPDATES_SHA256: v.optional(v.string()),
    PIPELINE_RELEASE_SHA256: v.optional(v.string()),
    PIPELINE_DELIVERY_SHA256: v.optional(v.string()),
    SOURCE_MONITORING_ENABLED: v.optional(v.string()),
    STUDIO_API_KEY: v.optional(v.string()),
    PUBLIC_SITE_URL: v.optional(v.string()),
    V3_NEWSROOM_TOKEN: v.optional(v.string()),
    V3_REVIEWER_TOKEN: v.optional(v.string()),
    V3_POLL_MAX_BODIES: v.optional(v.string()),
    V3_POLL_MAX_DOCS_PER_BODY: v.optional(v.string()),
  },
})

app.use(auth, {
  httpPrefix: '/auth',
  env: {
    AUTH_PRIVATE_KEY: app.env.AUTH_PRIVATE_KEY,
    AUTH_JWKS: app.env.AUTH_JWKS,
  },
})

app.use(oauth, {
  name: 'oauthGoogle',
  httpPrefix: '/oauth/google',
  env: {
    CLIENT_ID: app.env.AUTH_GOOGLE_CLIENT_ID,
    CLIENT_SECRET: app.env.AUTH_GOOGLE_CLIENT_SECRET,
  },
})

// App HTTP stays at the site root. Do not mount with httpPrefix: "/api".
app.use(staticHosting)

app.use(rateLimiter)

app.use(workpool, { name: 'pipelinePool' })

app.use(agentmail, {
  env: {
    AGENTMAIL_API_KEY: app.env.AGENTMAIL_API_KEY,
  },
})

export default app
