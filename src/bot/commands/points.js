import {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  escapeMarkdown,
} from 'discord.js';
import { config } from '../../config.js';
import { log } from '../../logger.js';
import { OpenCloudError, openCloudConfigured } from '../../roblox/openCloud.js';
import { requestPointAdjustment } from '../../roblox/botCommands.js';
import { lookupUsername } from '../../roblox/publicApis.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const MAX_AMOUNT = 1_000_000_000;
const NOT_ADMIN = 'Only server administrators can use this command.';

function buildCommand(name, description) {
  return new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((opt) =>
      opt.setName('user').setDescription('Roblox username or numeric UserId').setRequired(true).setMaxLength(64),
    )
    .addIntegerOption((opt) =>
      opt.setName('amount').setDescription('Whole number of points').setRequired(true).setMinValue(1).setMaxValue(MAX_AMOUNT),
    )
    .addStringOption((opt) =>
      opt.setName('reason').setDescription('Reason for this adjustment (3–200 characters)').setRequired(true).setMinLength(3).setMaxLength(200),
    )
    .addStringOption((opt) =>
      opt.setName('request_id').setDescription('Reuse an ID from a timed-out request').setRequired(false).setMaxLength(100),
    );
}

export const addPointsCommand = buildCommand('addpoints', "Add points to a player's balance (admin only)");
export const removePointsCommand = buildCommand('removepoints', "Remove points from a player's balance (admin only)");

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

function isAdmin(interaction) {
  return interaction.guildId === config.discord.guildId &&
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true;
}

async function resolvePlayer(input) {
  const raw = input.trim().replace(/^@/, '');
  if (/^\d+$/.test(raw)) {
    const userId = Number(raw);
    return Number.isSafeInteger(userId) && userId > 0
      ? { player: { userId, label: `UserId ${userId}` } }
      : { error: 'That numeric UserId is invalid. Enter a positive Roblox UserId.' };
  }
  if (!USERNAME_PATTERN.test(raw)) {
    return { error: 'Enter a Roblox username (3–20 letters, numbers, or underscores) or a positive numeric UserId.' };
  }
  const user = await lookupUsername(raw, { excludeBannedUsers: false });
  return user
    ? { player: { userId: user.id, label: user.name || raw } }
    : { error: `Could not resolve Roblox username “${raw}”. Check its spelling or try the player's numeric UserId.` };
}

function errorMessage(err) {
  if (err instanceof OpenCloudError) {
    if (err.code === 'not_configured') return 'Roblox Open Cloud is not configured on this bot.';
    if (err.code === 'rate_limited' || err.code === 'auth') return err.message;
    if (err.code === 'invalid_command') return err.message;
    if (err.code === 'api') return `${err.message}. Check that the Open Cloud key has MessagingService publish access for this universe.`;
    if (err.code === 'network') return 'The bot could not reach Roblox Open Cloud. Check the bot host’s network connection and try again.';
    return 'Could not send the point adjustment to the Roblox game.';
  }
  return 'Unexpected error while updating points.';
}

async function executePoints(interaction, direction) {
  if (!isAdmin(interaction)) return interaction.reply(ephemeral(NOT_ADMIN));
  if (!openCloudConfigured()) return interaction.reply(ephemeral('Roblox Open Cloud is not configured on this bot.'));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const resolved = await resolvePlayer(interaction.options.getString('user', true));
    if (!resolved.player) return interaction.editReply(resolved.error);
    const player = resolved.player;

    const amount = interaction.options.getInteger('amount', true);
    const reason = interaction.options.getString('reason', true).trim();
    if (!reason) return interaction.editReply('Provide a non-empty reason for this adjustment.');

    const result = await requestPointAdjustment({
      type: interaction.commandName,
      userId: player.userId,
      amount,
      reason,
      requestId: interaction.options.getString('request_id') ?? undefined,
      botName: interaction.user.username,
    });
    log.info(`/${interaction.commandName} ${result.pending ? 'pending' : result.ok ? 'applied' : 'rejected'}`, {
      adminId: interaction.user.id,
      userId: player.userId,
      amount: direction * amount,
      requestId: result.id,
      mode: result.mode,
      reason,
    });

    const verb = direction > 0 ? 'Added' : 'Removed';
    const status = result.pending
      ? '⏳'
      : result.ok
        ? '✅'
        : '❌';
    const gameMessage = result.message ? `\n${escapeMarkdown(result.message)}` : '';
    const modeMessage = result.ok ? ` Applied ${result.mode === 'offline' ? 'for the next join' : 'on the live server'}.` : '';
    return interaction.editReply({
      content: `${status} ${result.pending ? 'Point adjustment status is unknown' : result.ok ? `${verb} ${amount.toLocaleString('en-US')} points ${direction > 0 ? 'to' : 'from'} ${escapeMarkdown(player.label)}.` : 'The game rejected the point adjustment.'}${modeMessage}${gameMessage}\nRequest: ${result.id}`,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    log.error(`/${interaction.commandName} failed`, {
      message: err instanceof Error ? err.message : String(err),
      code: err instanceof OpenCloudError ? err.code : 'unexpected',
      status: err instanceof OpenCloudError ? err.status : undefined,
    });
    return interaction.editReply(errorMessage(err));
  }
}

export function executeAddPoints(interaction) {
  return executePoints(interaction, 1);
}

export function executeRemovePoints(interaction) {
  return executePoints(interaction, -1);
}
