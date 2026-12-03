import {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  escapeMarkdown,
} from 'discord.js';
import { config } from '../../config.js';
import { log } from '../../logger.js';
import { getEntry, incrementEntry, OpenCloudError, openCloudConfigured } from '../../roblox/openCloud.js';
import { lookupUsername } from '../../roblox/publicApis.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
const MAX_AMOUNT = 1_000_000_000;
const NOT_ADMIN = 'Only server administrators can use this command.';
const userLocks = new Map();

async function withUserLock(userId, action) {
  const key = String(userId);
  const previous = userLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  userLocks.set(key, current);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (userLocks.get(key) === current) userLocks.delete(key);
  }
}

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
      opt.setName('reason').setDescription('Reason for this adjustment').setRequired(true).setMaxLength(200),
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
    if (err.code === 'unsupported_points_value') return 'This player has a non-numeric points record. Adjustments only support numeric POINTS_DATASTORE entries.';
    if (err.code === 'insufficient_points') return 'The player does not have enough points for that removal.';
    if (err.code === 'network' || err.code === 'api') {
      return 'Roblox did not confirm the adjustment. Check the player balance before retrying to avoid applying it twice.';
    }
    return 'Could not update the points in Roblox Open Cloud.';
  }
  return 'Unexpected error while updating points.';
}

async function executePoints(interaction, direction) {
  if (!isAdmin(interaction)) return interaction.reply(ephemeral(NOT_ADMIN));
  if (!openCloudConfigured()) return interaction.reply(ephemeral('Roblox Open Cloud is not configured on this bot.'));
  if (!config.roblox.pointsDatastore) {
    return interaction.reply(ephemeral('Set POINTS_DATASTORE before using point adjustment commands.'));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const player = await resolvePlayer(interaction.options.getString('user', true));
    if (!player) return interaction.editReply('Enter a valid Roblox username or numeric UserId.');

    const amount = interaction.options.getInteger('amount', true);
    const reason = interaction.options.getString('reason', true).trim();
    if (!reason) return interaction.editReply('Provide a non-empty reason for this adjustment.');

    const datastoreName = config.roblox.pointsDatastore;
    const scope = config.roblox.pointsScope;
    const entryKey = String(player.userId);
    const newBalance = await withUserLock(player.userId, async () => {
      const current = await getEntry({ datastoreName, scope, entryKey });
      if (current !== null && (!Number.isSafeInteger(current) || current < 0)) {
        throw new OpenCloudError('unsupported_points_value', 'Points record is not a non-negative integer');
      }

      const balance = current ?? 0;
      if (direction < 0 && amount > balance) {
        throw new OpenCloudError('insufficient_points', 'Cannot remove more points than the current balance');
      }
      const updatedBalance = balance + direction * amount;
      if (updatedBalance < 0 || !Number.isSafeInteger(updatedBalance)) {
        throw new OpenCloudError('unsupported_points_value', 'Adjustment would create an invalid balance');
      }

      await incrementEntry({ datastoreName, scope, entryKey, amount: direction * amount });
      return updatedBalance;
    });
    log.info(`/${interaction.commandName} applied`, {
      adminId: interaction.user.id,
      userId: player.userId,
      amount: direction * amount,
      balance: newBalance,
      reason,
    });

    const verb = direction > 0 ? 'Added' : 'Removed';
    return interaction.editReply({
      content: `${verb} ${amount.toLocaleString('en-US')} points ${direction > 0 ? 'to' : 'from'} ${escapeMarkdown(player.label)}. Expected balance after adjustment: ${newBalance.toLocaleString('en-US')}.\nReason: ${escapeMarkdown(reason)}`,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    log.error(`/${interaction.commandName} failed`, err);
    return interaction.editReply(errorMessage(err));
  }
}

export function executeAddPoints(interaction) {
  return executePoints(interaction, 1);
}

export function executeRemovePoints(interaction) {
  return executePoints(interaction, -1);
}
