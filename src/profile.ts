/** Turning an uploaded resume into a profile. Alex confirms it before it is used. */
import { getProfile, addAction, log, saveProfile } from "./db";
import { Profile } from "./schema";
import type { Work } from "./queue";

export const profileWork: Work<typeof Profile> = {
  instructions: `Copy the attached resume into the structured profile. Copy wording exactly as written, especially highlights.
Do not infer, improve or add anything. Use an empty string, an empty list or null for whatever the resume does not state. In particular, never guess work authorization from a school, a name or a location.`,
  schema: Profile,
  async apply(env, _ref, answer) {
    // Re-reading a resume must not lose what Alex typed in and the resume can't say
    const old = (await getProfile(env))?.value;
    if (old) {
      answer.workAuthorization.authorizedInUs ??= old.workAuthorization.authorizedInUs;
      answer.workAuthorization.needsSponsorship ??= old.workAuthorization.needsSponsorship;
      answer.workAuthorization.over18 ??= old.workAuthorization.over18;
      answer.preferences.willingToRelocate ??= old.preferences.willingToRelocate;
      for (const k of ["salaryExpectation", "startDate", "noticePeriod", "heardAbout"] as const) answer.preferences[k] ||= old.preferences[k];
      for (const k of Object.keys(answer.contact) as (keyof Profile["contact"])[]) answer.contact[k] ||= old.contact[k];
    }
    await saveProfile(env, answer, false);
    await addAction(env, { kind: "profile", title: "Check your profile", detail: "Your resume has been read. Check it and fill in what is missing. The agent waits until you confirm it.", dedupe: "profile" });
    await log(env, "read the resume");
  },
};
