import { purgePageSignups } from '../newsletter/signup'
import { checkPendingDomains } from '../newsletter/domains'
import { INACTIVITY_HOUR_UTC, runInactivity } from '../accounts/inactivity'
import { adapters } from '../collect/adapters'
import { sendStreakWarnings } from '../streak/warnings'
import { collect } from '../collect/collect'
import { supabaseCollectStore } from '../collect/store'
import { claudeComposeModel } from '../compose/model'
import { claudeDraftModel } from '../draft/model'
import { supabaseDraftStore } from '../draft/store'
import { draft } from '../draft/draft'
import { claudeEngagementModel } from '../engagement/model'
import { supabaseEngagementStore } from '../engagement/store'
import { triageConversations } from '../engagement/triage'
import type { Env } from '../env'
import { sendCampaign } from '../newsletter/send'
import { sendDigests } from '../newsletter/digest'
import { supabaseDigestStore } from '../newsletter/store'
import { publish } from '../publish/publish'
import { supabasePublishStore } from '../publish/store'
import { claudeTriageModel } from '../triage/model'
import { supabaseTriageStore } from '../triage/store'
import { triage } from '../triage/triage'
import { jobClient } from './client'
import { networks } from './queue'
import { refreshIdleZernioTokens, revokeZernioGrants } from '../publish/zernio-oauth'

/** Must match wrangler.jsonc triggers.crons. */
export const COLLECT_CRON = '7 * * * *'
/** Posts and newsletters go out within 5 minutes of their time. */
export const PUBLISH_CRON = '*/5 * * * *'

/**
 * Hourly: collect the due sources, triage what waits, catch up on pending drafts, then
 * judge the new conversations of the engagement tool.
 */
export async function runScheduled(controller: ScheduledController, env: Env): Promise<void> {
  switch (controller.cron) {
    case COLLECT_CRON: {
      const db = jobClient(env)
      // Trials that ended unpaid and stopped subscriptions pause their topics first.
      const { error: billingError } = await db.rpc('sync_billing_pauses_for_jobs')
      if (billingError)
        console.warn(JSON.stringify({ job: 'billing', error: billingError.message }))
      await purgePageSignups(db).catch((e: Error) =>
        console.warn(JSON.stringify({ job: 'page-signups-purge', error: e.message })),
      )
      await checkPendingDomains(db).catch((e: Error) =>
        console.warn(JSON.stringify({ job: 'page-domains', error: e.message })),
      )
      const reports = await collect({ store: supabaseCollectStore(db), adapters })
      console.log(JSON.stringify({ job: 'collect', reports }))
      const triaged = await triage({ store: supabaseTriageStore(db), model: claudeTriageModel })
      console.log(JSON.stringify({ job: 'triage', report: triaged }))
      const drafted = await draft({
        store: supabaseDraftStore(db),
        model: claudeDraftModel,
        shorten: claudeComposeModel,
      })
      console.log(JSON.stringify({ job: 'draft', report: drafted }))
      const conversations = await triageConversations({
        store: supabaseEngagementStore(db),
        model: claudeEngagementModel,
      })
      console.log(JSON.stringify({ job: 'engagement-triage', report: conversations }))
      // Friday warnings: the publication streak of a topic breaks on Sunday otherwise.
      const streaks = await sendStreakWarnings(db)
      if (streaks.sent || streaks.failed)
        console.log(JSON.stringify({ job: 'streak-warnings', report: streaks }))
      // Once a day: inactive accounts are warned, then deleted a month later.
      if (new Date(controller.scheduledTime).getUTCHours() === INACTIVITY_HOUR_UTC) {
        const inactivity = await runInactivity(db)
        console.log(JSON.stringify({ job: 'inactivity', report: inactivity }))
        // Zernio connections: kept alive when idle, and those to end revoked.
        const zernio = await Promise.all([refreshIdleZernioTokens(db), revokeZernioGrants(db)])
          .then(([refreshed, revoked]) => ({ refreshed, revoked }))
          .catch((e: Error) => ({ error: e.message }))
        console.log(JSON.stringify({ job: 'zernio-oauth-upkeep', report: zernio }))
      }
      return
    }
    case PUBLISH_CRON: {
      const db = jobClient(env)
      const report = await publish({ store: supabasePublishStore(db), networks })
      if (report.sent || report.failed || report.retried)
        console.log(JSON.stringify({ job: 'publish', report }))
      // Newsletters whose weekly time has come (topics that send automatically).
      const digests = await sendDigests({
        store: supabaseDigestStore(db),
        send: sendCampaign,
        mode: 'scheduled',
      })
      if (digests.length) console.log(JSON.stringify({ job: 'digest', reports: digests }))
      return
    }
    default:
      console.warn(`No job bound to cron "${controller.cron}"`)
  }
}
