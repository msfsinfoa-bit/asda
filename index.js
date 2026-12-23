require('dotenv').config();
const fs = require('fs');
const D = require('discord.js');
const { PermissionFlagsBits: P, MessageFlags: F, ChannelType, ButtonStyle: S } = D;
const { TOKEN, PREFIX = '!', STAFF_ROLE_ID: STAFF, TICKET_CATEGORY_ID: CATEGORY, LOG_CHANNEL_ID: LOG } = process.env;

const client = new D.Client({ intents: ['Guilds', 'GuildMembers', 'GuildMessages', 'MessageContent', 'GuildVoiceStates', 'GuildModeration'] });

// ---------- storage ----------
const FILE = './data.json';
const db = { tickets: {}, warns: {}, scammers: {}, lockdown: {}, count: 0, ...(fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE)) : {}) };
const save = () => fs.writeFileSync(FILE, JSON.stringify(db, null, 2));

// ---------- helpers ----------
// Custom emojis only: a blank value shows nothing
const custom = k => process.env['E_' + k] || null;
const e = k => (custom(k) ? custom(k) + ' ' : '');
const text = t => new D.TextDisplayBuilder().setContent(t.slice(0, 3900));
// Containers with no accent color = no colored side line
function box(parts, rows = [], banner) {
  const c = new D.ContainerBuilder(), files = [];
  // A banner is an image link or a file next to index.js
  if (banner && (banner.startsWith('http') || fs.existsSync(banner))) {
    let url = banner;
    if (!banner.startsWith('http')) {
      const name = require('path').basename(banner);
      files.push(new D.AttachmentBuilder(banner, { name }));
      url = 'attachment://' + name;
    }
    c.addMediaGalleryComponents(new D.MediaGalleryBuilder().addItems(new D.MediaGalleryItemBuilder().setURL(url)));
  }
  [].concat(parts).forEach((p, i) => {
    if (i) c.addSeparatorComponents(new D.SeparatorBuilder());
    c.addTextDisplayComponents(text(p));
  });
  if (rows.length) c.addActionRowComponents(...rows);
  return { components: [c], files, flags: F.IsComponentsV2, allowedMentions: { parse: [] } };
}
const secret = t => ({ ...box(t), flags: F.IsComponentsV2 | F.Ephemeral });
const isStaff = m => m.permissions.has(P.ManageGuild) || (STAFF && m.roles.cache.has(STAFF));
async function log(guild, body, files = []) {
  const ch = LOG && guild.channels.cache.get(LOG);
  if (!ch) return;
  const msg = box(body);
  for (const f of files) msg.components[0].addFileComponents(new D.FileBuilder().setURL('attachment://' + f.name));
  await ch.send({ ...msg, files }).catch(console.error);
}

// ---------- tickets ----------
const TYPES = {
  scam: ['Report a Scammer', 'SCAM', 'Someone scammed you in ER:LC'],
  livery: ['Stolen Livery', 'LIVERY', 'Request a takedown of your livery'],
  els: ['Stolen ELS', 'ELS', 'Request a takedown of your ELS'],
  partner: ['Partnership', 'PARTNER', 'Work with @TraceCore'],
  support: ['General Support', 'SUPPORT', 'Anything else'],
};

function ticketPanel() {
  const menu = new D.StringSelectMenuBuilder().setCustomId('open').setPlaceholder('Choose a ticket type...')
    .addOptions(Object.entries(TYPES).map(([value, [label, emoji, description]]) => ({ value, label, description, ...(custom(emoji) && { emoji: custom(emoji) }) })));
  return box([
    `## ${e('LOGO')}@TraceCore Support\n*Need help? We've got you.*`,
    `>>> ${e('SCAM')}**Scam reports**\n${e('LIVERY')}**Stolen liveries**\n${e('ELS')}**Stolen ELS**\n${e('PARTNER')}**Partnerships**\n${e('SUPPORT')}**General support**`,
    `*Pick an option below. **Have your evidence ready!***`,
  ], [new D.ActionRowBuilder().addComponents(menu)], process.env.BANNER_TICKETS || './tickets.png');
}

function dashboardPanel() {
  return box([
    `## ${e('LOGO')}Welcome to @TraceCore\n***Protecting the ER:LC community.***`,
    `>>> **Who we are**\nA team that *investigates scammers* and helps creators protect their work in Emergency Response: Liberty County.`,
    `### What we do\n${e('SCAM')}**Catch scammers** and warn the community\n${e('LIVERY')}**Take down stolen liveries**\n${e('ELS')}**Take down stolen ELS** and other assets`,
    `### How it works\n**1.** Open a ticket\n**2.** Send your proof (*screenshots, video, IDs*)\n**3.** Our staff investigate and take action`,
  ], [], process.env.BANNER_DASHBOARD || './dashboard.png');
}

function ticketMessage(id) {
  const t = db.tickets[id];
  const [label, emoji] = TYPES[t.type];
  const btn = (cid, name, key, style) => {
    const b = new D.ButtonBuilder().setCustomId(cid).setLabel(name).setStyle(style);
    return custom(key) ? b.setEmoji(custom(key)) : b;
  };
  const row = new D.ActionRowBuilder().addComponents(
    btn('close', 'Close', 'CLOSE', S.Secondary),
    btn('closereason', 'Close with reason', 'REASON', S.Secondary),
    btn('claim', t.claimer ? 'Claimed' : 'Claim', 'CLAIM', S.Secondary).setDisabled(Boolean(t.claimer)),
    btn('status', 'Status', 'STATUS', S.Secondary));
  return box([
    `## ${e(emoji)}${label}\n${e('WAVE')}Hey <@${t.owner}>! ${STAFF ? `<@&${STAFF}>` : ''}\n>>> **A staff member will be with you shortly.**\n*Please add any proof while you wait.*`,
    `**Subject:** ${t.subject}\n**Details:** ${t.details}\n**Evidence:** ${t.evidence || '*None yet*'}`,
  ], [row]);
}

const input = (id, label, style, required, max) => new D.LabelBuilder().setLabel(label)
  .setTextInputComponent(new D.TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max));

async function createTicket(i, type) {
  await i.deferReply({ flags: F.Ephemeral });
  const reply = t => i.editReply(box(t));
  const open = Object.keys(db.tickets).find(id => db.tickets[id].owner === i.user.id && i.guild.channels.cache.has(id));
  if (open) return reply(`${e('NO')}You already have a ticket: <#${open}>`);
  const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
  const ch = await i.guild.channels.create({
    name: `${type}-${String(++db.count).padStart(4, '0')}`,
    type: ChannelType.GuildText,
    parent: CATEGORY || null,
    permissionOverwrites: [
      { id: i.guild.id, deny: [P.ViewChannel] },
      { id: i.user.id, allow },
      { id: client.user.id, allow: [...allow, P.ManageChannels] },
      ...(STAFF ? [{ id: STAFF, allow }] : []),
    ],
  });
  const get = k => i.fields.getTextInputValue(k);
  db.tickets[ch.id] = { owner: i.user.id, type, claimer: null, subject: get('subject'), details: get('details'), evidence: get('evidence') };
  save();
  await ch.send({ ...ticketMessage(ch.id), allowedMentions: { users: [i.user.id], roles: STAFF ? [STAFF] : [] } });
  await reply(`${e('OK')}Ticket created: ${ch}`);
}

async function closeTicket(i, reason) {
  const t = db.tickets[i.channelId];
  if (!t || t.closing) return i.reply(secret('This ticket is already closing.'));
  t.closing = true;
  await i.reply(box(`${e('CLOSE')}**Closing in 5 seconds...**\n>>> *Reason:* ${reason}`));
  let all = [], before;
  while (all.length < 1000) {
    const batch = await i.channel.messages.fetch({ limit: 100, before });
    all.push(...batch.values());
    if (batch.size < 100) break;
    before = batch.last().id;
  }
  const lines = all.reverse().map(m => `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content} ${m.attachments.map(a => a.url).join(' ')}`);
  const summary = `${e('CLOSE')}**Ticket closed:** ${i.channel.name}\n**Opened by:** <@${t.owner}>\n**Closed by:** ${i.user}\n**Claimed by:** ${t.claimer ? `<@${t.claimer}>` : 'Nobody'}\n**Reason:** ${reason}`;
  await log(i.guild, summary, [new D.AttachmentBuilder(Buffer.from(lines.join('\n')), { name: 'transcript.txt' })]);
  await client.users.send(t.owner, box(summary)).catch(() => {});
  setTimeout(async () => {
    await i.channel.delete().catch(console.error);
    delete db.tickets[i.channelId];
    save();
  }, 5000);
}

// ---------- record search ----------
function recordPanel() {
  const button = new D.ButtonBuilder().setCustomId('search').setLabel('Search a user').setStyle(S.Secondary);
  if (custom('SEARCH')) button.setEmoji(custom('SEARCH'));
  return box([
    `## ${e('SEARCH')}@TraceCore Record Search\n*Check someone before you trust them.*`,
    `>>> Press the button and enter a **Discord user ID**. The result is sent to your **DMs**.`,
  ], [new D.ActionRowBuilder().addComponents(button)], process.env.BANNER_RECORDS || './records.png');
}

async function searchRecord(i) {
  await i.deferReply({ flags: F.Ephemeral });
  const id = i.fields.getTextInputValue('id').trim();
  const user = /^\d{17,20}$/.test(id) && await client.users.fetch(id).catch(() => null);
  if (!user) return i.editReply(box(`${e('NO')}No Discord account found with that ID.`));
  const member = await i.guild.members.fetch(id).catch(() => null);
  const time = ms => `<t:${Math.floor(ms / 1000)}:D> (<t:${Math.floor(ms / 1000)}:R>)`;
  const scam = db.scammers[id];
  const parts = [
    scam ? `${e('SCAM')}**Scam record found**\n>>> ${scam.reason}` : `${e('OK')}**No scam record on our list.**\n*This does not guarantee they are safe.*`,
  ];
  // Warnings and bans are only shown to staff
  if (isStaff(i.member)) {
    const warns = (db.warns[`${i.guildId}:${id}`] || []).map((w, n) => `**${n + 1}.** ${w.reason}`).join('\n');
    const ban = await i.guild.bans.fetch(id).catch(() => null);
    parts.push(`**Warnings:**\n${warns || 'None'}\n**Banned here:** ${ban ? `Yes: ${ban.reason || 'No reason'}` : 'No'}`);
  }
  const profile = new D.SectionBuilder()
    .addTextDisplayComponents(text(`## ${user.tag}\n**Display name:** ${user.displayName}\n**ID:** ${id}\n**Account created:** ${time(user.createdTimestamp)}\n**Joined server:** ${member ? time(member.joinedTimestamp) : 'Not in this server'}\n**Bot:** ${user.bot ? 'Yes' : 'No'}`))
    .setThumbnailAccessory(new D.ThumbnailBuilder().setURL(user.displayAvatarURL({ size: 256 })));
  const c = new D.ContainerBuilder().addSectionComponents(profile);
  for (const p of parts) c.addSeparatorComponents(new D.SeparatorBuilder()).addTextDisplayComponents(text(p));
  const result = { components: [c], flags: F.IsComponentsV2, allowedMentions: { parse: [] } };
  try {
    await i.user.send(result);
    await i.editReply(box(`${e('OK')}Check your DMs.`));
  } catch {
    await i.editReply(result); // DMs closed: show it privately here
  }
}

client.on('interactionCreate', async i => {
  try {
    if (i.isButton() && i.customId === 'search') {
      return void await i.showModal(new D.ModalBuilder().setCustomId('record').setTitle('Record search')
        .addLabelComponents(input('id', 'Discord user ID', D.TextInputStyle.Short, true, 20)));
    }
    if (i.isModalSubmit() && i.customId === 'record') return void await searchRecord(i);
    if (i.isStringSelectMenu() && i.customId === 'open') {
      const type = i.values[0];
      await i.showModal(new D.ModalBuilder().setCustomId('new:' + type).setTitle(TYPES[type][0]).addLabelComponents(
        input('subject', 'Subject (user, asset or topic)', D.TextInputStyle.Short, true, 100),
        input('details', 'What happened?', D.TextInputStyle.Paragraph, true, 1500),
        input('evidence', 'Evidence links', D.TextInputStyle.Paragraph, false, 800)));
      return void i.message.edit({ ...ticketPanel(), attachments: [] }).catch(() => {}); // reset dropdown
    }
    if (i.isModalSubmit()) {
      if (i.customId.startsWith('new:')) return void await createTicket(i, i.customId.slice(4));
      if (i.customId === 'reason') return void await closeTicket(i, i.fields.getTextInputValue('reason'));
    }
    if (!i.isButton()) return;
    const t = db.tickets[i.channelId];
    if (!t) return void await i.reply(secret('This is not a saved ticket.'));
    if (i.customId === 'status') return void await i.reply(secret(`${e('STATUS')}${t.claimer ? `**Claimed** by <@${t.claimer}>` : '**Unclaimed**, *waiting for staff*'}`));
    if (i.customId === 'claim') {
      if (!isStaff(i.member)) return void await i.reply(secret(`${e('NO')}Staff only.`));
      if (t.claimer) return void await i.reply(secret('Already claimed.'));
      t.claimer = i.user.id; save();
      await i.update({ components: ticketMessage(i.channelId).components, allowedMentions: { parse: [] } });
      return void await i.followUp(box(`${e('CLAIM')}${i.user} **claimed this ticket.**`));
    }
    if (!isStaff(i.member) && i.user.id !== t.owner) return void await i.reply(secret(`${e('NO')}You can't close this.`));
    if (i.customId === 'close') await closeTicket(i, 'No reason given');
    if (i.customId === 'closereason') await i.showModal(new D.ModalBuilder().setCustomId('reason').setTitle('Close ticket')
      .addLabelComponents(input('reason', 'Reason', D.TextInputStyle.Paragraph, true, 500)));
  } catch (err) {
    console.error(err);
    if (i.deferred) i.editReply(box('Something went wrong. Check the console.')).catch(() => {});
    else if (!i.replied) i.reply(secret('Something went wrong. Check the console.')).catch(() => {});
  }
});

// ---------- moderation ----------
const cmds = {};
const cmd = (name, perm, usage, run) => (cmds[name] = { perm, usage, run });
const fail = msg => { throw Object.assign(new Error(msg), { user: true }); };
const idOf = s => (/\d{17,20}/.exec(s || '') || [])[0];
const userOf = async s => (idOf(s) && await client.users.fetch(idOf(s)).catch(() => null)) || fail('Mention a user or give their ID.');
const roleOf = (m, s) => m.guild.roles.cache.get(idOf(s)) || fail('Mention a role or give its ID.');
// Blocks acting on people above you or above the bot
async function target(m, s, optional) {
  const user = await userOf(s);
  const mem = await m.guild.members.fetch(user.id).catch(() => null);
  if (!mem) return optional ? { user, id: user.id } : fail('That user is not in this server.');
  const owner = m.guild.ownerId;
  if (mem.id === m.author.id || mem.id === owner) fail("You can't use this on yourself or the owner.");
  if (m.author.id !== owner && mem.roles.highest.comparePositionTo(m.member.roles.highest) >= 0) fail('Their role is equal to or above yours.');
  if (mem.roles.highest.comparePositionTo(m.guild.members.me.roles.highest) >= 0) fail('Their role is above mine.');
  return mem;
}
function safeRole(m, s) {
  const r = roleOf(m, s);
  if (m.author.id !== m.guild.ownerId && r.comparePositionTo(m.member.roles.highest) >= 0) fail('That role is equal to or above yours.');
  return r;
}
const why = a => a.join(' ') || 'No reason given';
async function punish(m, user, action, reason) {
  await log(m.guild, `**${action}**\n**User:** ${user} (${user.id})\n**Mod:** ${m.author}\n**Reason:** ${reason}`);
  return `${e('OK')}**${action}:** ${user}\n>>> ${reason}`;
}
const dm = (user, m, action, reason) => user.send(box(`**You were ${action} in ${m.guild.name}**\n>>> ${reason}`)).catch(() => {});
const duration = s => {
  const x = /^(\d+)([smhd])$/.exec(s || '') || fail('Use a time like 10m, 2h or 7d.');
  const ms = x[1] * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[x[2]];
  return ms <= 28 * 864e5 ? ms : fail('Max is 28d.');
};

cmd('ban', P.BanMembers, '@user [reason]', async (m, [u, ...r]) => {
  const t = await target(m, u, true), user = t.user; await dm(user, m, 'banned', why(r));
  await m.guild.bans.create(user.id, { reason: why(r) }); return punish(m, user, 'Banned', why(r));
});
cmd('unban', P.BanMembers, 'id [reason]', async (m, [u, ...r]) => {
  const user = await userOf(u); await m.guild.bans.remove(user.id, why(r)); return punish(m, user, 'Unbanned', why(r));
});
cmd('softban', P.BanMembers, '@user [reason]', async (m, [u, ...r]) => {
  const t = await target(m, u); await m.guild.bans.create(t.id, { deleteMessageSeconds: 604800, reason: why(r) });
  await m.guild.bans.remove(t.id); return punish(m, t.user, 'Softbanned', why(r));
});
cmd('banlist', P.BanMembers, '', async m => (await m.guild.bans.fetch({ limit: 30 })).map(b => `${b.user.tag} (${b.user.id})`).join('\n') || 'No bans.');
cmd('kick', P.KickMembers, '@user [reason]', async (m, [u, ...r]) => {
  const t = await target(m, u); await dm(t.user, m, 'kicked', why(r)); await t.kick(why(r)); return punish(m, t.user, 'Kicked', why(r));
});
cmd('timeout', P.ModerateMembers, '@user 10m [reason]', async (m, [u, d, ...r]) => {
  const t = await target(m, u); await t.timeout(duration(d), why(r)); return punish(m, t.user, `Timed out (${d})`, why(r));
});
cmd('untimeout', P.ModerateMembers, '@user', async (m, [u]) => {
  const t = await target(m, u); await t.timeout(null); return punish(m, t.user, 'Timeout removed', 'By staff');
});
cmd('warn', P.ModerateMembers, '@user reason', async (m, [u, ...r]) => {
  const t = await target(m, u); (db.warns[`${m.guildId}:${t.id}`] ||= []).push({ reason: why(r), mod: m.author.id }); save();
  await dm(t.user, m, 'warned', why(r)); return punish(m, t.user, 'Warned', why(r));
});
cmd('warnings', P.ModerateMembers, '@user', async (m, [u]) => {
  const user = await userOf(u);
  return (db.warns[`${m.guildId}:${user.id}`] || []).map((w, n) => `**${n + 1}.** ${w.reason} *by <@${w.mod}>*`).join('\n') || 'No warnings.';
});
cmd('delwarn', P.ModerateMembers, '@user number', async (m, [u, n]) => {
  const t = await target(m, u, true), list = db.warns[`${m.guildId}:${t.id}`] || [];
  if (!list[n - 1]) fail('No warning with that number.');
  list.splice(n - 1, 1); save(); return 'Warning removed.';
});
cmd('clearwarns', P.ModerateMembers, '@user', async (m, [u]) => {
  const t = await target(m, u, true); delete db.warns[`${m.guildId}:${t.id}`]; save(); return 'Warnings cleared.';
});

async function purge(m, n, filter = () => true) {
  const amount = Number(n);
  if (!Number.isInteger(amount) || amount < 1 || amount > 99) fail('Give a number from 1 to 99.');
  await m.delete();
  const msgs = (await m.channel.messages.fetch({ limit: 100 })).filter(filter).first(amount);
  const done = await m.channel.bulkDelete(msgs, true);
  const sent = await m.channel.send(box(`${e('OK')}Deleted **${done.size}** messages.`));
  setTimeout(() => sent.delete().catch(() => {}), 4000);
}
cmd('purge', P.ManageMessages, '1-99', (m, [n]) => purge(m, n));
cmd('purgeuser', P.ManageMessages, '@user 1-99', (m, [u, n]) => purge(m, n, x => x.author.id === idOf(u)));
cmd('purgebots', P.ManageMessages, '1-99', (m, [n]) => purge(m, n, x => x.author.bot));
cmd('purgelinks', P.ManageMessages, '1-99', (m, [n]) => purge(m, n, x => /https?:\/\/|discord\.gg/i.test(x.content)));
cmd('purgefiles', P.ManageMessages, '1-99', (m, [n]) => purge(m, n, x => x.attachments.size > 0));
cmd('pin', P.ManageMessages, 'messageID', async (m, [id]) => { await (await m.channel.messages.fetch(idOf(id) || fail('Give a message ID.'))).pin(); return 'Pinned.'; });
cmd('unpin', P.ManageMessages, 'messageID', async (m, [id]) => { await (await m.channel.messages.fetch(idOf(id) || fail('Give a message ID.'))).unpin(); return 'Unpinned.'; });

const perm = (name, change, done) => cmd(name, P.ManageChannels, '', async m => {
  await m.channel.permissionOverwrites.edit(m.guild.roles.everyone, change); return done;
});
perm('lock', { SendMessages: false }, 'Channel locked.');
perm('unlock', { SendMessages: null }, 'Channel unlocked.');
perm('hide', { ViewChannel: false }, 'Channel hidden.');
perm('unhide', { ViewChannel: null }, 'Channel visible.');
cmd('lockdown', P.Administrator, '', async m => {
  const everyone = m.guild.roles.everyone;
  for (const c of m.guild.channels.cache.filter(c => c.type === ChannelType.GuildText).values()) {
    if (!c.permissionsFor(everyone).has([P.ViewChannel, P.SendMessages])) continue;
    db.lockdown[c.id] = c.permissionOverwrites.cache.get(everyone.id)?.allow.has(P.SendMessages) ? true : null;
    await c.permissionOverwrites.edit(everyone, { SendMessages: false }).catch(console.error);
  }
  save(); return '**Server locked down.**';
});
cmd('unlockdown', P.Administrator, '', async m => {
  for (const [id, old] of Object.entries(db.lockdown)) {
    const c = m.guild.channels.cache.get(id);
    if (!c) continue;
    await c.permissionOverwrites.edit(m.guild.roles.everyone, { SendMessages: old }); delete db.lockdown[id];
  }
  save(); return '**Lockdown lifted.**';
});
cmd('slowmode', P.ManageChannels, 'seconds', async (m, [s]) => { await m.channel.setRateLimitPerUser(Number(s) || 0); return `Slowmode: ${Number(s) || 0}s`; });
cmd('rename', P.ManageChannels, 'name', async (m, a) => { await m.channel.setName(a.join('-') || fail('Give a name.')); return 'Renamed.'; });
cmd('topic', P.ManageChannels, 'text', async (m, a) => { await m.channel.setTopic(a.join(' ')); return 'Topic updated.'; });
cmd('clone', P.ManageChannels, '', async m => `Cloned: ${await m.channel.clone()}`);
cmd('nuke', P.Administrator, 'confirm', async (m, [c]) => {
  if (c !== 'confirm') fail(`This deletes all messages here. Type ${PREFIX}nuke confirm`);
  const copy = await m.channel.clone(); await copy.setPosition(m.channel.position); await m.channel.delete();
  await copy.send(box('**Channel nuked.**'));
});

cmd('nick', P.ManageNicknames, '@user name', async (m, [u, ...n]) => { await (await target(m, u)).setNickname(n.join(' ') || null); return 'Nickname updated.'; });
cmd('resetnick', P.ManageNicknames, '@user', async (m, [u]) => { await (await target(m, u)).setNickname(null); return 'Nickname reset.'; });
cmd('addrole', P.ManageRoles, '@user @role', async (m, [u, r]) => { await (await target(m, u)).roles.add(safeRole(m, r)); return 'Role added.'; });
cmd('removerole', P.ManageRoles, '@user @role', async (m, [u, r]) => { await (await target(m, u)).roles.remove(safeRole(m, r)); return 'Role removed.'; });

const voice = (name, flag, usage, run) => cmd(name, flag, usage, async (m, [u, arg]) => {
  const t = await target(m, u); if (!t.voice.channel) fail('They are not in voice.');
  await run(t, arg, m); return punish(m, t.user, name, 'Voice moderation');
});
voice('vcmute', P.MuteMembers, '@user', t => t.voice.setMute(true));
voice('vcunmute', P.MuteMembers, '@user', t => t.voice.setMute(false));
voice('deafen', P.DeafenMembers, '@user', t => t.voice.setDeaf(true));
voice('undeafen', P.DeafenMembers, '@user', t => t.voice.setDeaf(false));
voice('vckick', P.MoveMembers, '@user', t => t.voice.disconnect());
voice('vcmove', P.MoveMembers, '@user channelID', (t, c) => t.voice.setChannel(idOf(c) || fail('Give a voice channel ID.')));

// Scammer database
cmd('scammer', P.BanMembers, '@user reason + proof', async (m, [u, ...r]) => {
  const user = await userOf(u); if (!r.length) fail('Include a reason and proof.');
  db.scammers[user.id] = { reason: r.join(' '), mod: m.author.id }; save(); return punish(m, user, 'Added to scammer list', r.join(' '));
});
cmd('unscammer', P.BanMembers, '@user', async (m, [u]) => { const user = await userOf(u); delete db.scammers[user.id]; save(); return punish(m, user, 'Removed from scammer list', 'By staff'); });
cmd('check', null, '@user', async (m, [u]) => {
  const user = await userOf(u), s = db.scammers[user.id];
  return s ? `${e('SCAM')}**${user} is on the scammer list**\n>>> ${s.reason}` : `${e('OK')}${user} is *not on our list*. Still be careful!`;
});
cmd('scammers', P.ModerateMembers, '', async () => Object.entries(db.scammers).map(([id, s]) => `<@${id}> (${id}): ${s.reason.slice(0, 80)}`).join('\n') || 'List is empty.');

cmd('userinfo', null, '[@user]', async (m, [u]) => {
  const user = u ? await userOf(u) : m.author, mem = await m.guild.members.fetch(user.id).catch(() => null);
  return `## ${user.tag}\n**ID:** ${user.id}\n**Created:** <t:${Math.floor(user.createdTimestamp / 1000)}:R>\n**Joined:** ${mem ? `<t:${Math.floor(mem.joinedTimestamp / 1000)}:R>` : 'Not here'}`;
});
cmd('serverinfo', null, '', async m => `## ${m.guild.name}\n**Members:** ${m.guild.memberCount}\n**Channels:** ${m.guild.channels.cache.size}\n**Roles:** ${m.guild.roles.cache.size}`);
cmd('roleinfo', null, '@role', async (m, [r]) => { const x = roleOf(m, r); return `**${x.name}**\nID: ${x.id}\nMembers: ${x.members.size}\nColor: ${x.hexColor}`; });
cmd('avatar', null, '[@user]', async (m, [u]) => (u ? await userOf(u) : m.author).displayAvatarURL({ size: 1024 }));
cmd('ping', null, '', async () => `${client.ws.ping}ms`);
cmd('say', P.ManageMessages, 'text', async (m, a) => { await m.channel.send(box(a.join(' ') || fail('Say what?'))); await m.delete(); });
cmd('announce', P.ManageGuild, '#channel text', async (m, [c, ...a]) => {
  const ch = m.guild.channels.cache.get(idOf(c)); if (!ch?.isTextBased() || !a.length) fail('Give a channel and text.');
  await ch.send(box(`## Announcement\n${a.join(' ')}`)); return 'Sent.';
});
cmd('dm', P.ManageGuild, '@user text', async (m, [u, ...a]) => { await (await userOf(u)).send(box(`**Message from ${m.guild.name}**\n>>> ${a.join(' ') || fail('Give a message.')}`)); return 'DM sent.'; });
cmd('senddashboardpanel', P.ManageGuild, '', async m => { await m.channel.send(dashboardPanel()); await m.delete(); });
cmd('sendticketpanel', P.ManageGuild, '', async m => { await m.channel.send(ticketPanel()); await m.delete(); });
cmd('sendrecordpanel', P.ManageGuild, '', async m => { await m.channel.send(recordPanel()); await m.delete(); });
cmd('help', null, '', async () => `## ${e('LOGO')}Commands (${Object.keys(cmds).length})\n` + Object.entries(cmds).map(([n, c]) => `\`${PREFIX}${n}${c.usage ? ' ' + c.usage : ''}\``).join(' · '));

client.on('messageCreate', async m => {
  if (!m.guild || m.author.bot) return;
  // Accepts both "!cmd" and ".!cmd"
  const used = [PREFIX, '.' + PREFIX].find(p => m.content.startsWith(p));
  if (!used) return;
  const [name, ...args] = m.content.slice(used.length).trim().split(/\s+/);
  if (!Object.hasOwn(cmds, name.toLowerCase())) return;
  const c = cmds[name.toLowerCase()];
  try {
    if (c.perm && !m.member.permissions.has(c.perm)) fail("You don't have permission.");
    const out = await c.run(m, args);
    if (out) await m.channel.send(box(out));
  } catch (err) {
    if (!err.user) console.error(err);
    await m.channel.send(box(`${e('NO')}${err.user ? err.message : 'Failed. Check my permissions and role position.'}`)).catch(() => {});
  }
});

// Plain welcome message when someone joins
client.on('guildMemberAdd', async member => {
  const ch = member.guild.channels.cache.get(process.env.WELCOME_CHANNEL_ID);
  if (!ch) return;
  await ch.send({ content: `>>> ${e('WELCOME')}${member} Welcome to **@TraceCore** hope we help, enjoy!`, allowedMentions: { users: [member.id] } }).catch(console.error);
});

// ---------- rotating custom status ----------
// STATUS_MESSAGES is split by "|". STATUS_INTERVAL is in seconds (minimum 15).
function startStatus() {
  const messages = (process.env.STATUS_MESSAGES || '').split('|').map(s => s.trim()).filter(Boolean);
  if (!messages.length) return;
  const seconds = Math.min(Math.max(Number(process.env.STATUS_INTERVAL) || 30, 15), 86400);
  let n = 0;
  const update = () => {
    const state = messages[n++ % messages.length].slice(0, 128);
    client.user.setActivity({ type: D.ActivityType.Custom, name: 'Custom Status', state });
  };
  update();
  setInterval(update, seconds * 1000);
}

client.once('clientReady', () => { console.log(`Online as ${client.user.tag}`); startStatus(); });
process.on('unhandledRejection', console.error);
client.login(TOKEN);