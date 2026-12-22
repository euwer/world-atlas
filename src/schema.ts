import { z } from 'zod'
const id = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const label = z.string().trim().min(1)
const point = z.tuple([z.number().min(-100).max(100), z.number().min(-55).max(55)])
const orbit = z.tuple([z.number().positive(), z.number().min(-0.78).max(1.55), z.number()])
const link = z.url({ protocol: /^https$/ })
export const place = z
  .strictObject({
    id,
    name: label,
    aliases: z.array(label),
    kind: z.enum(['region', 'city', 'district', 'landmark', 'realm']),
    region: id.nullable(),
    summary: label,
    sources: z.array(z.strictObject({ title: label, url: link })).min(1),
    checked: z.iso.date(),
    placement: z.enum(['confirmed', 'inferred', 'unknown', 'non-geographic', 'interpretation']),
    point: point.nullable(),
    note: label,
  })
  .refine(
    (p) => !['unknown', 'non-geographic'].includes(p.placement) || !p.point,
    'Unlocated places must omit coordinates',
  )
export const book = z
  .strictObject({
    title: label,
    brand: label.optional(),
    private: z.boolean(),
    notices: z.array(label),
    credits: z.array(label).min(1),
    source: link,
    center: point,
    survey: z
      .strictObject({
        meters: z.number().positive(),
        range: z.number().positive(),
        continent: z.strictObject({ meters: z.number().positive(), origin: point }).optional(),
      })
      .optional(),
    width: z.number().positive(),
    height: z.number().positive(),
    labels: z.array(
      z.strictObject({
        id,
        icon: id,
        text: label.optional(),
        offset: point.optional(),
        bounds: z
          .tuple([point, point])
          .refine(([[w, s], [e, n]]) => w < e && s < n, 'Expected southwest and northeast bounds')
          .optional(),
        crest: z
          .string()
          .regex(/^[MmZzLlHhVvCcSsQqTtAa0-9., +\-]+$/)
          .optional(),
        side: z.boolean().optional(),
      }),
    ),
    highlights: z.array(id).optional(),
    illustrations: z.array(id).max(12).optional(),
    seas: z.array(z.strictObject({ name: label, point, angle: z.number() })),
    traffic: z
      .array(
        z.strictObject({
          model: id,
          center: z.tuple([z.number(), z.number(), z.number()]),
          radius: z.number().positive(),
          straight: z.number().nonnegative(),
          speed: z.number().nonnegative(),
          count: z.number().int().min(1).max(40),
          length: z.number().positive(),
          scale: z.number().positive(),
          phase: z.number(),
          flight: z.boolean().optional(),
          angle: z.number().optional(),
        }),
      )
      .optional(),
    districts: z.array(
      z.strictObject({
        id,
        description: label,
        base: z.number().optional(),
        clearance: z
          .object({
            step: z.number().positive(),
            columns: z.number().int().min(2),
            heights: z.array(z.number().finite()).min(4).max(262144),
          })
          .strict()
          .refine(
            (c) => c.heights.length % c.columns === 0 && c.heights.length >= 2 * c.columns,
            'Incomplete camera clearance rows',
          )
          .optional(),
        vents: z
          .array(z.tuple([z.number(), z.number(), z.number()]))
          .max(256)
          .optional(),
        siteOffset: z.tuple([z.number(), z.number()]).optional(),
        hollow: z
          .strictObject({
            halfSize: z.tuple([z.number().positive(), z.number().positive()]),
            rim: z.number().positive(),
            lamps: z
              .array(z.tuple([z.number(), z.number(), z.number(), z.number().positive()]))
              .max(8)
              .optional(),
            passages: z
              .array(
                z.strictObject({
                  center: z.tuple([z.number(), z.number()]),
                  halfSize: z.tuple([z.number().positive(), z.number().positive()]),
                  clearance: z.tuple([z.number().positive(), z.number().positive()]),
                  rim: z.number().positive(),
                  ceiling: z.number().positive().optional(),
                }),
              )
              .max(16)
              .optional(),
          })
          .optional(),
        approach: id.optional(),
        extensions: z.array(id).optional(),
        width: z.number().positive(),
        height: z.number().positive(),
        target: z.number(),
        overview: z
          .strictObject({ offset: z.tuple([z.number(), z.number()]), camera: orbit })
          .optional(),
        canal: z
          .strictObject({
            level: z.number().positive(),
            divide: z.number(),
            spray: z.array(z.tuple([z.number(), z.number(), z.number().positive()])).length(4),
          })
          .optional(),
        water: z
          .strictObject({ level: z.number(), color: z.string().regex(/^#[0-9a-f]{6}$/i) })
          .optional(),
        stops: z.array(
          z.strictObject({
            name: label,
            track: id.optional(),
            dock: z.enum(['left', 'right']).optional(),
            previousSlug: id.optional(),
            viewpointOnly: z.boolean().optional(),
            place: id.optional(),
            point: z.tuple([z.number(), z.number(), z.number()]),
            camera: orbit.optional(),
          }),
        ),
      }),
    ),
    places: z.array(place).min(1),
  })
  .superRefine((w, ctx) => {
    const ids = new Map(w.places.map((p) => [p.id, p]))
    function issue(message: string) {
      ctx.addIssue({ code: 'custom', message })
    }
    if (ids.size !== w.places.length) issue('Duplicate place ID')
    for (const district of w.districts)
      for (const stop of district.stops) {
        if (stop.place && !ids.has(stop.place)) issue('Unknown viewpoint place ' + stop.place)
        if (stop.track && !w.traffic?.some((t) => t.flight && t.model === stop.track))
          issue('Unknown flight model ' + stop.track)
      }
    if (w.survey && (!w.districts.length || !w.districts.some((d) => d.canal)))
      issue('A metric survey requires a basin and at least one district')
    if (w.districts.some((d) => !w.survey && d.approach)) issue('Approaches require a metric survey')
    for (const id of [...(w.illustrations || []), ...(w.highlights || [])])
      if (!ids.has(id)) issue('Unknown place ' + id)
    for (const p of w.places) {
      let q: Place | undefined = p
      const visited = new Set<string>()
      while (q?.region) {
        if (visited.has(q.id)) {
          issue('Parent cycle at ' + p.id)
          break
        }
        visited.add(q.id)
        q = ids.get(q.region)
        if (!q) issue('Broken parent at ' + p.id)
      }
    }
    for (const item of [...w.districts, ...w.labels])
      if (!ids.get(item.id)?.point) issue('Missing map anchor ' + item.id)
    for (const group of [w.labels, w.districts])
      if (new Set(group.map((p) => p.id)).size !== group.length) issue('Duplicate anchor')
  })
export type Place = z.output<typeof place>
export type World = z.output<typeof book>
export type District = World['districts'][number]
export type Point = [number, number]
