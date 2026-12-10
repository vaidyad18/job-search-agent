
import { Link } from 'react-router';
import {
  BriefcaseBusiness,
  Users,
  Mail,
  ArrowRight,
  Search,
  Clock,
} from 'lucide-react';

export default function DashboardPage() {
  return (
    <div className="space-y-8">
      <section>
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          JOB SEARCH WORKSPACE
        </p>

        <h1 className="mt-2 text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
          Find the right people. Get referred.
        </h1>

        <p className="mt-3 max-w-2xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">
          Paste a job posting, discover relevant employees at the company,
          and reach out to them through personalized emails.
        </p>
      </section>

      <section className="rounded-2xl border border-indigo-100 bg-indigo-50 p-6 dark:border-indigo-500/20 dark:bg-indigo-500/5 sm:p-8">
        <div className="max-w-2xl">
          <div className="flex size-11 items-center justify-center rounded-xl bg-indigo-600 text-white">
            <BriefcaseBusiness className="size-5" />
          </div>

          <h2 className="mt-5 text-xl font-semibold text-zinc-900 dark:text-white">
            Start with a job posting
          </h2>

          <p className="mt-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
            Add a job URL or paste its description. The agent will extract
            the job details so you can discover employees at that company.
          </p>

          <Link
            to="/jobs/new"
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-3 text-sm font-medium text-white transition hover:bg-indigo-700"
          >
            Find referral contacts
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          Your workflow
        </h2>

        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Three simple steps to start your outreach.
        </p>

        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
            <Search className="size-5 text-indigo-600 dark:text-indigo-400" />

            <h3 className="mt-4 font-semibold text-zinc-900 dark:text-white">
              1. Discover people
            </h3>

            <p className="mt-2 text-sm leading-6 text-zinc-500 dark:text-zinc-400">
              Find SDE1s, SDE2s, engineering managers, tech leads and CTOs.
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
            <Users className="size-5 text-indigo-600 dark:text-indigo-400" />

            <h3 className="mt-4 font-semibold text-zinc-900 dark:text-white">
              2. Review contacts
            </h3>

            <p className="mt-2 text-sm leading-6 text-zinc-500 dark:text-zinc-400">
              Check their roles, profile sources and email eligibility.
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
            <Mail className="size-5 text-indigo-600 dark:text-indigo-400" />

            <h3 className="mt-4 font-semibold text-zinc-900 dark:text-white">
              3. Send emails
            </h3>

            <p className="mt-2 text-sm leading-6 text-zinc-500 dark:text-zinc-400">
              Personalize your templates and send emails to selected contacts.
            </p>
          </div>
        </div>
      </section>

      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-start gap-3">
          <Clock className="mt-0.5 size-5 text-zinc-400" />

          <div>
            <h3 className="font-medium text-zinc-900 dark:text-white">
              Follow up consistently
            </h3>

            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Keep track of your outreach and pending follow-ups.
            </p>
          </div>
        </div>

        <Link
          to="/followups"
          className="inline-flex items-center gap-2 text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400"
        >
          View follow-ups
          <ArrowRight className="size-4" />
        </Link>
      </section>
    </div>
  );
}
