/**
 * Sample clients and jobs, at least one for every stage the screens show, dated around today.
 * Run after `pnpm db:seed`, with `pnpm db:seed:demo`. Adds them once. Never run it on real data.
 * The sample files are rows only: nothing is in file storage, so they cannot be downloaded.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { AssignService } from '../assign/assign.service.js';
import { istDate } from '../common/time.js';
import type { AuthUser } from '../common/types.js';
import type { JobStatus, UploadKind } from '../generated/prisma/client.js';
import { JobsService } from '../jobs/jobs.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ShareService } from '../share/share.service.js';
import { ShootsService } from '../shoots/shoots.service.js';

/** +91 00000… is no real subscriber, so nothing sent to a sample number can reach a person. */
const phone = (n: number) => `+9100000${String(44000 + n)}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** `days` from today at a clock time in India. */
const at = (days: number, time: string) =>
  new Date(`${istDate(new Date(Date.now() + days * DAY))}T${time}:00+05:30`);
const ago = (ms: number) => new Date(Date.now() - ms);

if (process.env.NODE_ENV === 'production')
  throw new Error('Sample data is not for a production database');

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
});
try {
  await addSample();
} finally {
  await app.close();
}

async function addSample() {
  const prisma = app.get(PrismaService);
  if (await prisma.client.findUnique({ where: { phone: phone(1) } })) {
    console.log('Sample data is already there; nothing added.');
    return;
  }

  const account = (email: string) =>
    prisma.user.findUnique({ where: { email } });
  const sales = await account('sales@reeload.test');
  const ops = await account('ops@reeload.test');
  const ravi = await account('reelmaker@reeload.test');
  if (!sales || !ops || !ravi)
    throw new Error('Run `pnpm db:seed` first: the demo accounts are missing');
  const as = (user: typeof ravi) => user as unknown as AuthUser;

  // Extra reelmakers, with the same sign-in password as the demo reelmaker.
  const extra = async (
    name: string,
    fullName: string,
    baseCity: string,
    kind: 'full_time' | 'freelance',
    n: number,
  ) => {
    const { passwordHash, mustChangePassword } = ravi;
    return prisma.user.upsert({
      where: { email: `${name}@reeload.test` },
      update: {},
      create: {
        email: `${name}@reeload.test`,
        fullName,
        phone: phone(900 + n),
        role: 'reelmaker',
        passwordHash,
        mustChangePassword,
        reelmaker: { create: { kind, baseCity } },
      },
    });
  };
  const arjun = await extra('arjun', 'Arjun Rao', 'Hyderabad', 'full_time', 1);
  const meera = await extra('meera', 'Meera Iyer', 'Hyderabad', 'full_time', 2);
  const sana = await extra('sana', 'Sana Sheikh', 'Chennai', 'freelance', 3);
  const vikram = await extra(
    'vikram',
    'Vikram Nair',
    'Bengaluru',
    'freelance',
    4,
  );

  let count = 0;
  async function job(o: {
    client: string;
    startsAt: Date;
    city: string;
    area: string;
    status: JobStatus;
    minutes?: number;
    who?: { id: string };
    pending?: boolean;
    advance?: number;
    paid?: boolean;
  }) {
    count += 1;
    const amount = 18_000;
    const minutes = o.minutes ?? 120;
    const client = await prisma.client.create({
      data: { name: o.client, phone: phone(count), city: o.city },
    });
    const row = await prisma.job.create({
      data: {
        clientId: client.id,
        status: o.status,
        city: o.city,
        area: o.area,
        address: `${o.area}, ${o.city}`,
        mapsUrl: `https://maps.google.com/?q=${encodeURIComponent(`${o.area}, ${o.city}`)}`,
        startsAt: o.startsAt,
        durationMinutes: minutes,
        onsiteContactName: 'Anitha R.',
        onsiteContactPhone: phone(500 + count),
        brief: '2 reels: the space, the team and one customer moment.',
        consent: o.status !== 'draft',
        createdById: sales!.id,
        confirmedAt: o.status === 'draft' ? null : ago(3 * DAY),
        releasedAt: ['released', 'paid', 'delivered'].includes(o.status)
          ? ago(DAY)
          : null,
        money: { create: { agreedAmount: amount } },
      },
    });
    const received = o.paid ? amount : o.advance;
    if (received)
      await prisma.payment.create({
        data: {
          jobId: row.id,
          amount: received,
          method: 'upi',
          reference: `SAMPLE${String(count).padStart(4, '0')}`,
          isAdvance: !o.paid,
          recordedById: sales!.id,
        },
      });
    if (o.who) {
      const booking = await prisma.assignment.create({
        data: {
          jobId: row.id,
          reelmakerId: o.who.id,
          startsAt: o.startsAt,
          endsAt: new Date(o.startsAt.getTime() + minutes * 60_000),
          status: o.pending ? 'pending' : 'accepted',
          assignedById: ops!.id,
          respondedAt: o.pending ? null : ago(2 * DAY),
        },
      });
      await prisma.auditLog.create({
        data: {
          entity: 'assignments',
          entityId: booking.id,
          action: 'insert',
          details: { jobId: row.id, reelmakerId: o.who.id },
          actorId: ops!.id,
          at: ago(3 * DAY),
        },
      });
    }
    return row;
  }

  /** Finished uploads: two check-in photos, then raw clips and edited reels. */
  async function files(
    jobId: string,
    by: { id: string },
    startsAt: Date,
    raw: number,
    edited: number,
  ) {
    const done = new Date(
      Math.min(startsAt.getTime() + 4 * HOUR, Date.now() - HOUR),
    );
    const list: [UploadKind, string, string, number][] = [
      ['proof', 'selfie.jpg', 'image/jpeg', 2_100_000],
      ['proof', 'location.jpg', 'image/jpeg', 2_400_000],
    ];
    for (let i = 0; i < raw; i++)
      list.push([
        'raw',
        `IMG_${4021 + i}.MOV`,
        'video/quicktime',
        640_000_000 - i * 30_000_000,
      ]);
    for (let i = 0; i < edited; i++)
      list.push([
        'edited',
        `Reel_0${i + 1}.mp4`,
        'video/mp4',
        86_000_000 - i * 12_000_000,
      ]);
    for (const [kind, fileName, contentType, size] of list)
      await prisma.upload.create({
        data: {
          jobId,
          kind,
          fileName,
          contentType,
          sizeBytes: BigInt(size),
          objectKey: `sample/${randomUUID()}`,
          status: 'complete',
          uploadedById: by.id,
          createdAt: done,
          completedAt: done,
        },
      });
  }

  const checkin = (
    jobId: string,
    who: { id: string },
    when: Date,
    verified: boolean,
  ) =>
    prisma.checkin.create({
      data: {
        jobId,
        reelmakerId: who.id,
        requestedAt: when,
        otpSends: 1,
        otpLastSentAt: when,
        method: verified ? 'otp' : null,
        verifiedAt: verified ? when : null,
        completedAt: verified ? when : null,
      },
    });

  // Waiting for a reelmaker.
  const hyd = { city: 'Hyderabad', status: 'confirmed' as const };
  await job({
    ...hyd,
    client: 'Saffron Table',
    area: 'Banjara Hills',
    startsAt: at(1, '10:00'),
    advance: 5_000,
  });
  await job({
    ...hyd,
    client: 'Deccan Motors',
    area: 'Gachibowli',
    startsAt: at(1, '16:00'),
  });
  await job({
    ...hyd,
    client: 'Café Bloom',
    area: 'Jubilee Hills',
    startsAt: at(3, '09:00'),
  });
  await job({
    client: 'Northwind Fitness',
    city: 'Bengaluru',
    area: 'Indiranagar',
    status: 'confirmed',
    startsAt: at(5, '10:00'),
  });
  await job({
    client: 'Meadow Clinic',
    city: 'Chennai',
    area: 'Adyar',
    status: 'confirmed',
    startsAt: at(6, '11:00'),
  });
  await job({
    client: 'Kalpa Interiors',
    city: 'Hyderabad',
    area: 'Manikonda',
    status: 'draft',
    startsAt: at(8, '08:00'),
  });

  // Booked.
  await job({
    client: 'Sunrise Yoga',
    city: 'Hyderabad',
    area: 'Kondapur',
    status: 'accepted',
    startsAt: at(1, '09:00'),
    minutes: 240,
    who: meera,
  });
  await job({
    client: 'Olive Homes',
    city: 'Chennai',
    area: 'T. Nagar',
    status: 'assigned',
    startsAt: at(1, '11:00'),
    minutes: 180,
    who: sana,
    pending: true,
  });
  await job({
    client: 'Cedar Bakery',
    city: 'Hyderabad',
    area: 'Begumpet',
    status: 'assigned',
    startsAt: at(3, '15:00'),
    who: ravi,
    pending: true,
  });
  const silks = await job({
    client: 'Lakshmi Silks',
    city: 'Vijayawada',
    area: 'Governorpet',
    status: 'accepted',
    startsAt: at(2, '11:00'),
    minutes: 240,
    who: sana,
  });
  const jewellers = await job({
    client: 'Aurum Jewellers',
    city: 'Hyderabad',
    area: 'Kukatpally',
    status: 'assigned',
    startsAt: at(4, '16:00'),
    who: arjun,
    pending: true,
  });

  // On site: the code has not arrived.
  const soon = new Date(Date.now() + HOUR / 2);
  const grooves = await job({
    client: 'Urban Grooves',
    city: 'Hyderabad',
    area: 'Madhapur',
    status: 'accepted',
    startsAt: soon,
    who: arjun,
  });
  await checkin(grooves.id, arjun, ago(8 * 60_000), false);

  // Shot, with files overdue.
  const shot = at(-3, '11:00');
  const late = await job({
    client: 'Nizam Biryani',
    city: 'Hyderabad',
    area: 'Tolichowki',
    status: 'reached',
    startsAt: shot,
    who: ravi,
  });
  await checkin(late.id, ravi, shot, true);

  // Uploaded: one to review with extra time, one to release.
  const gymAt = at(-1, '06:00');
  const gym = await job({
    client: 'FitHub Gym',
    city: 'Chennai',
    area: 'Anna Nagar',
    status: 'uploaded',
    startsAt: gymAt,
    who: arjun,
    advance: 6_000,
  });
  await files(gym.id, arjun, gymAt, 6, 2);
  await checkin(gym.id, arjun, gymAt, true);
  const extraTime = await prisma.extraTime.create({
    data: {
      jobId: gym.id,
      minutes: 90,
      note: 'Second batch arrived late',
      addedById: ops.id,
    },
  });
  await prisma.priceChange.create({
    data: {
      jobId: gym.id,
      delta: 2_000,
      reason: '90 minutes over the booked time',
      extraTimeId: extraTime.id,
      requestedById: sales.id,
    },
  });
  const smilesAt = at(-2, '10:00');
  const smiles = await job({
    client: 'Bright Smiles Dental',
    city: 'Hyderabad',
    area: 'Kondapur',
    status: 'uploaded',
    startsAt: smilesAt,
    who: ravi,
    advance: 5_000,
  });
  await files(smiles.id, ravi, smilesAt, 9, 3);
  await checkin(smiles.id, ravi, smilesAt, true);

  // Paid, and delivered.
  const spiceAt = at(-9, '19:00');
  const spice = await job({
    client: 'Spice Route',
    city: 'Hyderabad',
    area: 'Somajiguda',
    status: 'paid',
    startsAt: spiceAt,
    who: meera,
    paid: true,
  });
  await files(spice.id, meera, spiceAt, 3, 1);
  const harbourAt = at(-12, '10:00');
  const harbour = await job({
    client: 'Harbour Homes',
    city: 'Chennai',
    area: 'Besant Nagar',
    status: 'paid',
    startsAt: harbourAt,
    who: meera,
    paid: true,
  });
  await files(harbour.id, meera, harbourAt, 4, 2);
  await job({
    client: 'Tulip Events',
    city: 'Hyderabad',
    area: 'Secunderabad',
    status: 'cancelled',
    startsAt: at(-4, '18:00'),
  });

  // Leave, then the events the screens explain, made the same way the app makes them.
  const assign = app.get(AssignService, { strict: false });
  const away = (who: { id: string }, from: number, to: number, note: string) =>
    assign.addLeave(as(ops), {
      reelmaker_id: who.id,
      from: at(from, '00:00').toISOString(),
      to: at(to, '00:00').toISOString(),
      note,
    });
  await away(vikram, 1, 2, 'Family function');
  await away(meera, 10, 12, 'Holiday');
  await away(sana, 5, 6, 'Out of town');

  await app
    .get(ShootsService, { strict: false })
    .respond(as(arjun), jewellers.id, {
      accept: false,
      reason: 'Cannot travel that evening',
    });
  const jobs = app.get(JobsService, { strict: false });
  await jobs.reschedule(as(sales), silks.id, {
    starts_at: at(5, '11:00').toISOString(),
    reason: 'Client asked for a later day',
  });
  await jobs.release(as(ops), smiles.id);
  await app
    .get(ShareService, { strict: false })
    .create(as(ops), harbour.id, {});

  for (const [clientName, outcome, note] of [
    ['Blue Lotus Spa', 'spoken', 'Wants two reels for the reopening'],
    ['Kiran Sweets', 'follow_up', 'Call back after the festival week'],
    ['Saffron Table', 'approved', 'Confirmed with an advance'],
  ] as const)
    await prisma.contactLog.create({
      data: { salespersonId: sales.id, clientName, outcome, note },
    });

  console.log(`Added ${count} sample jobs.`);
}
