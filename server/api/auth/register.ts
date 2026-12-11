import { randomBytes } from 'crypto'
import { getMethod } from 'h3'
import { prisma } from '../../utils/prisma'
import { sendEmail } from '../../utils/resend'
import { supabaseAdmin } from '../../utils/supabase'
import { siteUrl } from '../../utils/site'
import { clientIp, overLimit, parseRegistration, STUDENT_ROLE } from '../../utils/students'
import { parsePlacement, resolvePlacement } from '../../utils/academic'
import { consentFrom } from '../../utils/consent'
import { defineApiHandler, HttpError, readJsonBody, respond } from '../../utils/http'

const GENERIC
  = 'If your details are eligible, a verification link has been sent to your school email. Open it to finish signing up.'

const TEN_MIN = 10 * 60 * 1000
const ONE_HOUR = 60 * 60 * 1000

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!)
}

async function audit(action: string, key: string, extra: Record<string, unknown> = {}, userId?: string) {
  await prisma.auditLog.create({
    data: { userId: userId ?? null, action, details: JSON.stringify({ k: key, ...extra }), performedBy: null }
  })
}

// ---------------------------------------------------------------------------
// POST /api/auth/register  — public student self-registration
//
// Always answers with the same message whether or not the email / student ID is
// already taken, so it cannot be used to discover who has an account.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') {
    return respond(event, 405, { error: 'Method not allowed' })
  }

  const ipKey = `|ip=${clientIp(event.node.req.headers)}|`
  if (await overLimit(prisma, 'student_register_attempt', ipKey, 8, TEN_MIN)) {
    throw new HttpError(429, 'Too many sign-up attempts. Please wait a few minutes and try again.')
  }

  const body = await readJsonBody(event)
  const input = parseRegistration(body)
  // Recorded, not just required (benchmark BC-1): who agreed, to which version
  // of the notice, and when.
  const consent = consentFrom(body ?? {}, 'register')
  // Academic placement (optional): validated against the reference data. The
  // legacy free-text `program` column is still filled in — with the program's
  // official name when a placement was chosen — so older screens keep working.
  const placement = await resolvePlacement(prisma, parsePlacement(body ?? {}))

  const emailKey = `|em=${input.email}|`
  if (await overLimit(prisma, 'student_register_attempt', emailKey, 3, ONE_HOUR)) {
    throw new HttpError(429, 'Too many sign-up attempts for this email. Please try again later.')
  }
  await audit('student_register_attempt', ipKey + emailKey)

  // Existing account for this email? An imported/provisioned student has no
  // auth link yet and is claimable; a real duplicate is refused.
  const existing = await prisma.user.findUnique({ where: { email: input.email } })
  if (existing) {
    const claimable = existing.role === STUDENT_ROLE && existing.authId === null
    if (!claimable) {
      let staleUnverified = false
      if (existing.role === STUDENT_ROLE && existing.authId) {
        const { data: au } = await supabaseAdmin.auth.admin.getUserById(existing.authId)
        staleUnverified = !!au?.user && !au.user.email_confirmed_at
      }
      if (!staleUnverified) {
        await audit('student_register_duplicate', emailKey, { reason: 'email' })
        return { message: GENERIC }
      }
      // A previous sign-up that never verified: replace it so the person can retry.
      await prisma.user.delete({ where: { id: existing.id } })
      if (existing.authId) await supabaseAdmin.auth.admin.deleteUser(existing.authId)
    }
  }

  const takenNo = await prisma.studentProfile.findUnique({
    where: { studentNo: input.studentNo },
    include: { user: { select: { id: true, email: true, role: true, authId: true } } }
  })
  if (takenNo) {
    const sameClaimable = existing?.id === takenNo.userId && takenNo.user.authId === null
    if (!sameClaimable) {
      await audit('student_register_duplicate', emailKey, { reason: 'studentNo' })
      return { message: GENERIC }
    }
  }

  // Creates the (unconfirmed) auth user and returns the verification link.
  const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
    type: 'signup',
    email: input.email,
    // Throwaway password nobody knows; the student chooses their own on the page the link opens.
    password: randomBytes(32).toString('base64url') + 'aA1!',
    options: { redirectTo: `${siteUrl()}/reset-password?welcome=1`, data: { full_name: input.name } }
  })
  if (linkError || !link?.user) {
    console.error('[register] generateLink failed:', linkError?.message)
    return { message: GENERIC }
  }

  // A provisioned student row is claimed in place: its internal id stays stable,
  // so every historical attendance/fine/enrollment row keeps pointing at it.
  const claim = await prisma.user.findFirst({
    where: {
      OR: [
        { email: input.email },
        { studentProfile: { is: { studentNo: input.studentNo } } }
      ],
      authId: null,
      role: STUDENT_ROLE
    },
    include: { studentProfile: true }
  })

  try {
    if (claim) {
      const profileUpdate = placement
        ? {
            studentNo: input.studentNo,
            program: placement.programName,
            collegeId: placement.collegeId,
            programId: placement.programId,
            yearLevel: placement.yearLevel,
            sectionId: placement.sectionId
          }
        : {
            studentNo: input.studentNo,
            program: claim.studentProfile?.program ?? input.program
          }

      await prisma.user.update({
        where: { id: claim.id },
        data: {
          authId: link.user.id,
          email: input.email,
          name: input.name,
          position: 'Student',
          role: STUDENT_ROLE,
          mustChangePassword: false,
          active: true,
          provisioned: false,
          claimedAt: new Date(),
          consentAt: consent.consentAt,
          consentVersion: consent.consentVersion,
          consentSource: consent.consentSource,
          studentProfile: claim.studentProfile
            ? { update: profileUpdate }
            : {
                create: {
                  studentNo: input.studentNo,
                  program: placement?.programName ?? input.program,
                  collegeId: placement?.collegeId ?? null,
                  programId: placement?.programId ?? null,
                  yearLevel: placement?.yearLevel ?? null,
                  sectionId: placement?.sectionId ?? null
                }
              }
        }
      })
      await audit('student_claimed', `|uid=${claim.id}|`, { userId: claim.id })
    } else {
      await prisma.user.create({
        data: {
          id: link.user.id,
          authId: link.user.id,
          email: input.email,
          name: input.name,
          position: 'Student',
          role: STUDENT_ROLE,
          mustChangePassword: false,
          active: true,
          // Demonstrable consent (plan §11.2): the version matters as much as the
          // timestamp, because the notice will change.
          consentAt: consent.consentAt,
          consentVersion: consent.consentVersion,
          consentSource: consent.consentSource,
          studentProfile: {
            create: {
              studentNo: input.studentNo,
              program: placement?.programName ?? input.program,
              collegeId: placement?.collegeId ?? null,
              programId: placement?.programId ?? null,
              yearLevel: placement?.yearLevel ?? null,
              sectionId: placement?.sectionId ?? null
            }
          }
        }
      })
    }
  } catch (err) {
    console.error('[register] database write failed:', err instanceof Error ? err.message : err)
    await supabaseAdmin.auth.admin.deleteUser(link.user.id).catch(() => {})
    return { message: GENERIC }
  }

  const { error: sendError } = await sendEmail('student_verification', {
    from: process.env.RESEND_FROM_EMAIL!,
    to: input.email,
    subject: 'Verify your USC Attendance account',
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #1e293b; margin-bottom: 16px;">Confirm your email</h2>
        <p style="color: #475569; line-height: 1.6;">
          Hi ${escapeHtml(input.name)},<br/><br/>
          Thanks for signing up for the USC Attendance portal. Confirm your school email and choose your password to activate your account.
        </p>
        <a href="${link.properties.action_link}"
           style="display: inline-block; padding: 12px 24px; background-color: #d4a843; color: #1e293b;
                  font-weight: bold; text-decoration: none; border-radius: 8px; margin: 16px 0;">
          Verify email and set password
        </a>
        <p style="color: #94a3b8; font-size: 12px; line-height: 1.6;">
          If you didn't sign up, you can ignore this message and no account will be activated.
        </p>
        <p style="color: #94a3b8; font-size: 12px;">- USC Attendance · ISUFST Dingle Campus</p>
      </div>
    `
  })
  if (sendError) {
    console.error('[register] Resend send failed:', sendError.message)
  }

  await audit('student_registered', emailKey, {}, link.user.id)
  return { message: GENERIC }
})
