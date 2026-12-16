import { and, eq, ne } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import {
  achievementSettings,
  authIdentities,
  availabilityBusyDates,
  availabilityDays,
  availabilityBusySlots,
  availabilitySlots,
  calendarFeeds,
  calendarImportBusy,
  calendarImports,
  calendarPinnedGames,
  complaints,
  entityViews,
  gameApplications,
  gameRolls,
  userDiceStats,
  gameInvites,
  replacementCalls,
  replacementInvites,
  gameMembers,
  games,
  gmBlacklist,
  hiddenProfileGames,
  legalAcceptances,
  notes,
  notificationPrefs,
  notifications,
  playAgain,
  playerRequests,
  pollVotes,
  ratings,
  sanctionAppeals,
  sanctions,
  savedSearches,
  sessionAttendance,
  sessionRsvp,
  sessions,
  testerReports,
  textAlerts,
  userAchievements,
  userProfiles,
  userSettings,
  users,
  clubGms,
  clubEventSignups,
  conventionSignups,
  gameVenues,
  partnerMembers,
  conventionSlots,
  conventions,
  clubEventTables,
  partners,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';

/**
 * «Завантажити мої дані»: усе, що людина ввела чи що зібрано про неї, без чужих даних, секретів
 * (відбитки сеансів, посилань) і внутрішніх позначок персоналу. Нова таблиця з даними людини — сюди ж
 * (тест звіряє перелік).
 */
export async function exportMyData(
  { db }: Pick<AppDeps, 'db'>,
  userId: number,
  now = new Date(),
): Promise<{ exportedAt: string; account: object } & Record<string, unknown>> {
  const [account] = await db
    .select({
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      avatarSource: users.avatarSource,
      customAvatarUrl: users.customAvatarUrl,
      birthDate: users.birthDate,
      role: users.role,
      timezone: users.timezone,
      locale: users.locale,
      uiTheme: users.uiTheme,
      uiSendAnimation: users.uiSendAnimation,
      uiDiceAnimation: users.uiDiceAnimation,
      uiShareDesign: users.uiShareDesign,
      uiOthersDesign: users.uiOthersDesign,
      myLimits: users.myLimits,
      tour: users.tour,
      privacy: users.privacy,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(and(eq(users.id, userId), ne(users.status, 'deleted')));
  if (!account) throw new AppError(401, 'UNAUTHENTICATED');
  return {
    exportedAt: now.toISOString(),
    account,
    blockedPeople: await db
      .select({ publicId: users.publicId, since: gmBlacklist.createdAt })
      .from(gmBlacklist)
      .innerJoin(users, eq(users.id, gmBlacklist.userId))
      .where(eq(gmBlacklist.gmUserId, userId)),
    legal: await db
      .select({
        doc: legalAcceptances.doc,
        version: legalAcceptances.version,
        acceptedAt: legalAcceptances.acceptedAt,
      })
      .from(legalAcceptances)
      .where(eq(legalAcceptances.userId, userId)),
    signIn: await db
      .select({
        provider: authIdentities.provider,
        subject: authIdentities.subject,
        displayName: authIdentities.displayName,
        avatarUrl: authIdentities.avatarUrl,
        createdAt: authIdentities.createdAt,
      })
      .from(authIdentities)
      .where(eq(authIdentities.userId, userId)),
    activeSessions: await db
      .select({
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        userAgent: sessions.userAgent,
        ip: sessions.ip,
      })
      .from(sessions)
      .where(eq(sessions.userId, userId)),
    profile: await db
      .select({
        bio: userProfiles.bio,
        city: userProfiles.city,
        favoriteSystemIds: userProfiles.favoriteSystemIds,
        preferredFormats: userProfiles.preferredFormats,
        experience: userProfiles.experience,
        welcomesNewcomers: userProfiles.welcomesNewcomers,
        privacy: userProfiles.privacy,
      })
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId)),
    hiddenProfileGames: await db
      .select({ gameId: hiddenProfileGames.gameId, createdAt: hiddenProfileGames.createdAt })
      .from(hiddenProfileGames)
      .where(eq(hiddenProfileGames.userId, userId)),
    settings: await db
      .select({
        calendarAutoBusy: userSettings.calendarAutoBusy,
        gameAutoProgress: userSettings.gameAutoProgress,
      })
      .from(userSettings)
      .where(eq(userSettings.userId, userId)),
    notificationSettings: await db
      .select({
        telegram: notificationPrefs.telegram,
        site: notificationPrefs.site,
        reminderOffsets: notificationPrefs.reminderOffsets,
        quietHoursEnabled: notificationPrefs.quietHoursEnabled,
        quietHoursStart: notificationPrefs.quietHoursStart,
        quietHoursEnd: notificationPrefs.quietHoursEnd,
      })
      .from(notificationPrefs)
      .where(eq(notificationPrefs.userId, userId)),
    notifications: await db
      .select({
        type: notifications.type,
        category: notifications.category,
        payload: notifications.payload,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .where(eq(notifications.userId, userId)),
    freeTime: await db
      .select({
        weekday: availabilitySlots.weekday,
        startMin: availabilitySlots.startMin,
        endMin: availabilitySlots.endMin,
      })
      .from(availabilitySlots)
      .where(eq(availabilitySlots.userId, userId)),
    busyTime: await db
      .select({
        weekday: availabilityBusySlots.weekday,
        startMin: availabilityBusySlots.startMin,
        endMin: availabilityBusySlots.endMin,
      })
      .from(availabilityBusySlots)
      .where(eq(availabilityBusySlots.userId, userId)),
    busyDates: await db
      .select({ date: availabilityBusyDates.date })
      .from(availabilityBusyDates)
      .where(eq(availabilityBusyDates.userId, userId)),
    specialDays: await db
      .select({
        date: availabilityDays.date,
        slots: availabilityDays.slots,
        busySlots: availabilityDays.busySlots,
      })
      .from(availabilityDays)
      .where(eq(availabilityDays.userId, userId)),
    calendarLink: await db
      .select({ createdAt: calendarFeeds.createdAt, lastAccessAt: calendarFeeds.lastAccessAt })
      .from(calendarFeeds)
      .where(eq(calendarFeeds.userId, userId)),
    calendarImport: await db
      .select({
        host: calendarImports.host,
        lastSyncAt: calendarImports.lastSyncAt,
        lastError: calendarImports.lastError,
        eventsCount: calendarImports.eventsCount,
        createdAt: calendarImports.createdAt,
      })
      .from(calendarImports)
      .where(eq(calendarImports.userId, userId)),
    calendarImportBusy: await db
      .select({ startsAt: calendarImportBusy.startsAt, endsAt: calendarImportBusy.endsAt })
      .from(calendarImportBusy)
      .where(eq(calendarImportBusy.userId, userId)),
    pinnedGames: await db
      .select({ gameId: calendarPinnedGames.gameId, createdAt: calendarPinnedGames.createdAt })
      .from(calendarPinnedGames)
      .where(eq(calendarPinnedGames.userId, userId)),
    gamesAsMaster: await db
      .select({
        id: games.id,
        title: games.title,
        description: games.description,
        format: games.format,
        city: games.city,
        address: games.address,
        platform: games.platform,
        kind: games.kind,
        startsAt: games.startsAt,
        durationMinutes: games.durationMinutes,
        recurrence: games.recurrence,
        weekdays: games.weekdays,
        timezone: games.timezone,
        minPlayers: games.minPlayers,
        maxPlayers: games.maxPlayers,
        priceUah: games.priceUah,
        ageRating: games.ageRating,
        experience: games.experience,
        language: games.language,
        sessionsEstimate: games.sessionsEstimate,
        playStyles: games.playStyles,
        requirements: games.requirements,
        coverUrl: games.coverUrl,
        channelLinks: games.channelLinks,
        applicationQuestions: games.applicationQuestions,
        customWarnings: games.customWarnings,
        safetyTools: games.safetyTools,
        linesCustom: games.linesCustom,
        veilsCustom: games.veilsCustom,
        status: games.status,
        unlisted: games.unlisted,
        showInChannel: games.showInChannel,
        showOnPartners: games.showOnPartners,
        autoProgressSince: games.autoProgressSince,
        createdAt: games.createdAt,
      })
      .from(games)
      .where(eq(games.gmUserId, userId)),
    memberships: await db
      .select({
        gameId: gameMembers.gameId,
        role: gameMembers.role,
        joinedAt: gameMembers.joinedAt,
        leftAt: gameMembers.leftAt,
        leftReason: gameMembers.leftReason,
        leaveNoteGm: gameMembers.leaveNoteGm,
        leaveNoteAdmin: gameMembers.leaveNoteAdmin,
      })
      .from(gameMembers)
      .where(eq(gameMembers.userId, userId)),
    // Ігротеки (План 85): записи на столи й столи, які людина веде.
    eventSignups: await db
      .select({
        table: clubEventTables.title,
        date: clubEventSignups.date,
        status: clubEventSignups.status,
        came: clubEventSignups.came,
        phone: clubEventSignups.phone,
      })
      .from(clubEventSignups)
      .innerJoin(clubEventTables, eq(clubEventTables.id, clubEventSignups.tableId))
      .where(eq(clubEventSignups.userId, userId)),
    eventTablesAsGm: await db
      .select({ title: clubEventTables.title, seats: clubEventTables.seats })
      .from(clubEventTables)
      .where(eq(clubEventTables.gmUserId, userId)),
    // Запити столів у закладах для ігор людини — з телефоном, який вона залишила.
    venueRequests: await db
      .select({
        gameId: gameVenues.gameId,
        venue: partners.name,
        status: gameVenues.status,
        note: gameVenues.note,
        phone: gameVenues.phone,
        requestedAt: gameVenues.requestedAt,
      })
      .from(gameVenues)
      .innerJoin(games, eq(games.id, gameVenues.gameId))
      .innerJoin(partners, eq(partners.id, gameVenues.partnerId))
      .where(eq(games.gmUserId, userId)),
    // Кабінет партнера (План 92): у яких партнерів людина координатор.
    partnerTeams: await db
      .select({
        partner: partners.name,
        canEditProfile: partnerMembers.canEditProfile,
        createdAt: partnerMembers.createdAt,
      })
      .from(partnerMembers)
      .innerJoin(partners, eq(partners.id, partnerMembers.partnerId))
      .where(eq(partnerMembers.userId, userId)),
    // Конвенти (План 91): записи на слоти й слоти, які людина веде.
    conventionSignups: await db
      .select({
        convention: conventions.title,
        slot: conventionSlots.title,
        day: conventionSlots.day,
        startTime: conventionSlots.startTime,
        status: conventionSignups.status,
        createdAt: conventionSignups.createdAt,
      })
      .from(conventionSignups)
      .innerJoin(conventionSlots, eq(conventionSlots.id, conventionSignups.slotId))
      .innerJoin(conventions, eq(conventions.id, conventionSignups.conventionId))
      .where(eq(conventionSignups.userId, userId)),
    conventionSlotsAsGm: await db
      .select({
        convention: conventions.title,
        slot: conventionSlots.title,
        day: conventionSlots.day,
        startTime: conventionSlots.startTime,
      })
      .from(conventionSlots)
      .innerJoin(conventions, eq(conventions.id, conventionSlots.conventionId))
      .where(eq(conventionSlots.gmUserId, userId)),
    // Клуби (План 84): де людина майстер, запрошена чи відхилила.
    clubs: await db
      .select({
        club: partners.name,
        status: clubGms.status,
        invitedAt: clubGms.invitedAt,
        respondedAt: clubGms.respondedAt,
      })
      .from(clubGms)
      .innerJoin(partners, eq(partners.id, clubGms.partnerId))
      .where(eq(clubGms.userId, userId)),
    applications: await db
      .select({
        id: gameApplications.id,
        gameId: gameApplications.gameId,
        status: gameApplications.status,
        message: gameApplications.message,
        questions: gameApplications.questions,
        answers: gameApplications.answers,
        constraints: gameApplications.constraints,
        cancelReason: gameApplications.cancelReason,
        createdAt: gameApplications.createdAt,
        decidedAt: gameApplications.decidedAt,
      })
      .from(gameApplications)
      .where(eq(gameApplications.userId, userId)),
    rsvp: await db
      .select({
        sessionId: sessionRsvp.sessionId,
        status: sessionRsvp.status,
        updatedAt: sessionRsvp.updatedAt,
      })
      .from(sessionRsvp)
      .where(eq(sessionRsvp.userId, userId)),
    attendance: await db
      .select({ sessionId: sessionAttendance.sessionId, present: sessionAttendance.present })
      .from(sessionAttendance)
      .where(eq(sessionAttendance.userId, userId)),
    pollVotes: await db
      .select({
        pollId: pollVotes.pollId,
        optionId: pollVotes.optionId,
        value: pollVotes.value,
        updatedAt: pollVotes.updatedAt,
      })
      .from(pollVotes)
      .where(eq(pollVotes.userId, userId)),
    notes: await db
      .select({
        scope: notes.scope,
        gameId: notes.gameId,
        sessionId: notes.sessionId,
        body: notes.body,
        updatedAt: notes.updatedAt,
      })
      .from(notes)
      .where(eq(notes.userId, userId)),
    diceRolls: await db
      .select({
        gameId: gameRolls.gameId,
        expression: gameRolls.expression,
        parts: gameRolls.parts,
        total: gameRolls.total,
        hidden: gameRolls.hidden,
        outcome: gameRolls.outcome,
        createdAt: gameRolls.createdAt,
      })
      .from(gameRolls)
      .where(eq(gameRolls.userId, userId)),
    diceStats:
      (
        await db
          .select({
            firstAt: userDiceStats.firstAt,
            counted: userDiceStats.counted,
            sidesMask: userDiceStats.sidesMask,
            bagAt: userDiceStats.bagAt,
            hundredAt: userDiceStats.hundredAt,
            critAt: userDiceStats.critAt,
            failAt: userDiceStats.failAt,
            oddsAt: userDiceStats.oddsAt,
            riseAt: userDiceStats.riseAt,
            fallAt: userDiceStats.fallAt,
            streakAt: userDiceStats.streakAt,
          })
          .from(userDiceStats)
          .where(eq(userDiceStats.userId, userId))
      )[0] ?? null,
    ratingsGiven: await db
      .select({
        gameId: ratings.gameId,
        sessionId: ratings.sessionId,
        kind: ratings.kind,
        role: ratings.role,
        declined: ratings.declined,
        overall: ratings.overall,
        criteria: ratings.criteria,
        comment: ratings.comment,
        createdAt: ratings.createdAt,
      })
      .from(ratings)
      .where(eq(ratings.raterId, userId)),
    savedSearches: await db
      .select({
        name: savedSearches.name,
        filters: savedSearches.filters,
        notify: savedSearches.notify,
        createdAt: savedSearches.createdAt,
      })
      .from(savedSearches)
      .where(eq(savedSearches.userId, userId)),
    lookingForGame: await db
      .select({
        systemIds: playerRequests.systemIds,
        genreIds: playerRequests.genreIds,
        format: playerRequests.format,
        city: playerRequests.city,
        kind: playerRequests.kind,
        language: playerRequests.language,
        freeOnly: playerRequests.freeOnly,
        about: playerRequests.about,
        paused: playerRequests.paused,
        expiresAt: playerRequests.expiresAt,
        createdAt: playerRequests.createdAt,
      })
      .from(playerRequests)
      .where(eq(playerRequests.userId, userId)),
    invites: await db
      .select({
        gameId: gameInvites.gameId,
        status: gameInvites.status,
        createdAt: gameInvites.createdAt,
        decidedAt: gameInvites.decidedAt,
      })
      .from(gameInvites)
      .where(eq(gameInvites.userId, userId)),
    // Запрошення на заміну (План 74): гра, сесія, відповідь.
    replacementInvites: await db
      .select({
        gameId: replacementCalls.gameId,
        sessionId: replacementCalls.sessionId,
        status: replacementInvites.status,
        createdAt: replacementInvites.createdAt,
        decidedAt: replacementInvites.decidedAt,
      })
      .from(replacementInvites)
      .innerJoin(replacementCalls, eq(replacementCalls.id, replacementInvites.callId))
      .where(eq(replacementInvites.userId, userId)),
    playAgain: await db
      .select({ gameId: playAgain.gameId, createdAt: playAgain.createdAt })
      .from(playAgain)
      .where(eq(playAgain.userId, userId)),
    achievements: await db
      .select({ key: userAchievements.key, earnedAt: userAchievements.earnedAt })
      .from(userAchievements)
      .where(eq(userAchievements.userId, userId)),
    achievementSettings: await db
      .select({
        visible: achievementSettings.visible,
        pins: achievementSettings.pins,
        frame: achievementSettings.frame,
      })
      .from(achievementSettings)
      .where(eq(achievementSettings.userId, userId)),
    complaints: await db
      .select({
        targetGameId: complaints.targetGameId,
        reason: complaints.reason,
        message: complaints.message,
        status: complaints.status,
        createdAt: complaints.createdAt,
      })
      .from(complaints)
      .where(eq(complaints.reporterId, userId)),
    restrictions: await db
      .select({
        type: sanctions.type,
        reason: sanctions.reason,
        startsAt: sanctions.startsAt,
        endsAt: sanctions.endsAt,
        liftedAt: sanctions.liftedAt,
      })
      .from(sanctions)
      .where(eq(sanctions.userId, userId)),
    appeals: await db
      .select({
        message: sanctionAppeals.message,
        status: sanctionAppeals.status,
        decidedAt: sanctionAppeals.decidedAt,
        decisionNote: sanctionAppeals.decisionNote,
        createdAt: sanctionAppeals.createdAt,
      })
      .from(sanctionAppeals)
      .where(eq(sanctionAppeals.userId, userId)),
    feedback: await db
      .select({
        kind: testerReports.kind,
        text: testerReports.text,
        pageUrl: testerReports.pageUrl,
        userAgent: testerReports.userAgent,
        createdAt: testerReports.createdAt,
      })
      .from(testerReports)
      .where(eq(testerReports.reporterId, userId)),
    flaggedTexts: await db
      .select({
        source: textAlerts.source,
        field: textAlerts.field,
        text: textAlerts.text,
        userFalseAt: textAlerts.userFalseAt,
        createdAt: textAlerts.createdAt,
      })
      .from(textAlerts)
      .where(eq(textAlerts.userId, userId)),
    views: await db
      .select({
        entityType: entityViews.entityType,
        entityId: entityViews.entityId,
        viewedAt: entityViews.viewedAt,
      })
      .from(entityViews)
      .where(eq(entityViews.userId, userId)),
  };
}
