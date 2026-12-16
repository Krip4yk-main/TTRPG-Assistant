import * as applications from './applications.js';
import * as availability from './availability.js';
import * as auth from './auth.js';
import * as calendar from './calendar.js';
import * as calendarImport from './calendar-import.js';
import * as calendarFeed from './calendar-feed.js';
import * as channel from './channel.js';
import * as demo from './demo.js';
import * as catalog from './catalog.js';
import * as events from './events.js';
import * as games from './games.js';
import * as jobs from './jobs.js';
import * as legal from './legal.js';
import * as moderation from './moderation.js';
import * as notes from './notes.js';
import * as notifications from './notifications.js';
import * as polls from './polls.js';
import * as profiles from './profiles.js';
import * as ratings from './ratings.js';
import * as achievements from './achievements.js';
import * as savedSearches from './saved-searches.js';
import * as scheduling from './scheduling.js';
import * as sessions from './sessions.js';
import * as sponsors from './sponsors.js';
import * as partners from './partners.js';
import * as clubEvents from './club-events.js';
import * as venues from './venues.js';
import * as poster from './poster.js';
import * as widgets from './widgets.js';
import * as sponsorBlock from './sponsor-block.js';
import * as gameExchange from './game-exchange.js';
import * as conventions from './conventions.js';
import * as testerReports from './tester-reports.js';
import * as timePolls from './time-polls.js';
import * as traffic from './traffic.js';
import * as gameRolls from './game-rolls.js';
import * as diceStats from './dice-stats.js';
import * as textAlerts from './text-alerts.js';
import * as users from './users.js';
import * as views from './views.js';

export * from './applications.js';
export * from './auth.js';
export * from './availability.js';
export * from './calendar.js';
export * from './calendar-import.js';
export * from './calendar-feed.js';
export * from './channel.js';
export * from './demo.js';
export * from './catalog.js';
export * from './events.js';
export * from './games.js';
export * from './jobs.js';
export * from './legal.js';
export * from './moderation.js';
export * from './notes.js';
export * from './notifications.js';
export * from './polls.js';
export * from './profiles.js';
export * from './ratings.js';
export * from './replacements.js';
export * from './achievements.js';
export * from './saved-searches.js';
export * from './scheduling.js';
export * from './sessions.js';
export * from './sponsors.js';
export * from './partners.js';
export * from './club-events.js';
export * from './venues.js';
export * from './poster.js';
export * from './widgets.js';
export * from './sponsor-block.js';
export * from './game-exchange.js';
export * from './conventions.js';
export * from './tester-reports.js';
export * from './time-polls.js';
export * from './traffic.js';
export * from './game-rolls.js';
export * from './dice-stats.js';
export * from './text-alerts.js';
export * from './users.js';
export * from './views.js';

export const schema = {
  ...users,
  ...auth,
  ...events,
  ...catalog,
  ...profiles,
  ...availability,
  ...games,
  ...channel,
  ...applications,
  ...sessions,
  ...notes,
  ...calendar,
  ...jobs,
  ...notifications,
  ...views,
  ...ratings,
  ...legal,
  ...moderation,
  ...demo,
  ...polls,
  ...scheduling,
  ...calendarImport,
  ...calendarFeed,
  ...testerReports,
  ...timePolls,
  ...traffic,
  ...gameRolls,
  ...diceStats,
  ...textAlerts,
  ...sponsors,
  ...partners,
  ...clubEvents,
  ...venues,
  ...poster,
  ...widgets,
  ...gameExchange,
  ...sponsorBlock,
  ...conventions,
  ...achievements,
  ...savedSearches,
};
export * from './play-again.js';
export * from './player-requests.js';
