import type { ComplaintReason, ComplaintStatus } from './moderation.js';
import type { TesterReportKind, TesterReportStatus } from './tester-reports.js';

/**
 * «Мої звернення» (План 63, `GET /api/me/requests`): лише свої скарги й відгуки про сайт.
 * Приватність: про санкцію щодо іншої людини — лише статус «вжито заходів», без виду й строку;
 * хто з адміністрації розглядав чи відповів — не показується.
 */
export interface MyComplaintDto {
  id: number;
  reason: ComplaintReason;
  message: string;
  status: ComplaintStatus;
  /** На кого скарга: нік і publicId (видалений акаунт — `nickname: null`). */
  targetUser: { publicId: string; nickname: string | null } | null;
  /** Яка гра: назва (гру прибрано — `title: null`). */
  targetGame: { id: number; title: string | null } | null;
  reply: string | null;
  repliedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface MyTesterReportDto {
  id: number;
  kind: TesterReportKind;
  text: string;
  pageUrl: string;
  status: TesterReportStatus;
  reply: string | null;
  repliedAt: string | null;
  processedAt: string | null;
  createdAt: string;
}

export interface MyRequestsDto {
  complaints: MyComplaintDto[];
  testerReports: MyTesterReportDto[];
  /** Скільки апеляцій на власні обмеження (вони — на «Обмеження акаунта»). */
  appealsCount: number;
}
