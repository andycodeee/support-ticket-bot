import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder, escapeMarkdown } from 'discord.js';
import { config } from '../../config.js';
import { log } from '../../logger.js';
import { OpenCloudError, openCloudConfigured } from '../../roblox/openCloud.js';
import { fetchBan } from '../../roblox/moderation.js';
import { lookupUsername } from '../../roblox/publicApis.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const NOT_ADMIN = 'Only server administrators can use this command.';

export const checkBanCommand = new SlashCommandBuilder()
  .setName('checkban')
  .setDescription("Check whether a player is banned in this experience (admin only)")
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addStringOption((opt) =>
    opt.setName('user').setDescription('Roblox username or numeric UserId').setRequired(true).setMaxLength(64),
  );

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

function isAdmin(interaction) {
  return interaction.guildId === config.discord.guildId &&
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true;
}

async function resolvePlayer(input) {
  const raw = input.trim().replace(/^@/, '');
  if (/^\d+$/.test(raw)) {
    const userId = Number(raw);
    return Number.isSafeInteger(userId) && userId > 0 ? { userId, label: `UserId ${userId}` } : null;
  }
  if (!USERNAME_PATTERN.test(raw)) return null;
  const user = await lookupUsername(raw, { excludeBannedUsers: false });
  return user ? { userId: user.id, label: user.name || raw } : null;
}

function errorMessage(err) {
  if (err instanceof OpenCloudError) {
    if (err.code === 'not_configured') return 'Roblox Open Cloud is not configured on this bot.';
    if (err.code === 'rate_limited' || err.code === 'auth') return err.message;
    return 'Could not read ModerationData from Roblox Open Cloud. Try again shortly.';
  }
  return 'Unexpected error while checking the ban status.';
}

export async function executeCheckBan(interaction) {
  if (!isAdmin(interaction)) return interaction.reply(ephemeral(NOT_ADMIN));
  if (!openCloudConfigured()) return interaction.reply(ephemeral('Roblox Open Cloud is not configured on this bot.'));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const player = await resolvePlayer(interaction.options.getString('user', true));
    if (!player) return interaction.editReply('Enter a valid Roblox username or numeric UserId.');

    const result = await fetchBan(player.userId);
    if (!result.banned) {
      return interaction.editReply({
        content: `🟢 ${escapeMarkdown(player.label)} is not banned.`,
        allowedMentions: { parse: [] },
      });
    }

    const record = result.record && typeof result.record === 'object' ? result.record : {};
    const reason = record.reason ?? record.Reason;
    const details = typeof reason === 'string' && reason.trim()
      ? `\nReason: ${escapeMarkdown(reason.trim()).slice(0, 500)}`
      : '';
    return interaction.editReply({
      content: `🔴 ${escapeMarkdown(player.label)} is banned.${details}`,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    log.error('/checkban failed', err);
    return interaction.editReply(errorMessage(err));
  }
}
