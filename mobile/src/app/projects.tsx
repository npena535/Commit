// Projects (DESIGN.md): a flat list with photo crops, names, last attempt dates, a plain status, and
// the latest note so it is there on the next visit. Names are edited on the project screen. A plain
// All / Trying / Sent filter appears once there is something to filter.
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { listProjects, type ProjectSummary } from '@/db/repository';
import { projectLine, shortDate } from '@/lib/format';
import { resolveStoredPath } from '@/photos/photos';
import { colors, radius, size, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Divider, SampleTag, Segmented, StatusTag } from '@/ui/Controls';

type Filter = 'all' | 'trying' | 'sent';

export default function ProjectsScreen() {
  const db = useSQLiteContext();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');

  // Reload whenever the list comes back into view: names, status and attempts change on other screens.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      listProjects(db)
        .then((rows) => {
          if (active) setProjects(rows);
        })
        .catch(() => {
          if (active) setProjects([]);
        });
      return () => {
        active = false;
      };
    }, [db]),
  );

  if (!projects) return null;

  const shown = filter === 'all' ? projects : projects.filter((project) => project.status === filter);
  const sentCount = projects.filter((project) => project.status === 'sent').length;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <FlatList
        data={shown}
        keyExtractor={(item) => item.id}
        contentInsetAdjustmentBehavior="automatic"
        ItemSeparatorComponent={Divider}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          projects.length > 1 ? (
            <Segmented<Filter>
              options={[
                { value: 'all', label: `All ${projects.length}` },
                { value: 'trying', label: `Trying ${projects.length - sentCount}` },
                { value: 'sent', label: `Sent ${sentCount}` },
              ]}
              value={filter}
              onChange={setFilter}
              style={styles.filter}
            />
          ) : undefined
        }
        ListEmptyComponent={
          projects.length ? (
            <View style={styles.empty}>
              <AppText variant="body" color={colors.text2}>
                {filter === 'sent' ? 'Nothing sent yet. Mark a problem Sent from its screen.' : 'Everything here is sent. Scan a wall for a new project.'}
              </AppText>
            </View>
          ) : (
            <View style={styles.empty}>
              <AppText variant="body" color={colors.text2}>
                No saved problems yet. Scan a wall to start one.
              </AppText>
              <Button title="Scan a wall" variant="primary" onPress={() => router.dismissTo('/')} />
            </View>
          )
        }
        renderItem={({ item }) => <ProjectRow project={item} />}
      />
    </View>
  );
}

function ProjectRow({ project }: { project: ProjectSummary }) {
  const when = project.last_attempt_at ? `Last tried ${shortDate(project.last_attempt_at)}` : `Saved ${shortDate(project.created_at)}`;
  const line = projectLine({ colorLabel: project.color_label, wallStyle: project.wall_style, topOut: project.top_out, attempts: project.attempt_count });
  const status = project.status === 'sent' ? 'Sent' : 'Trying';
  const thumbnail = resolveStoredPath(project.thumbnail_path ?? project.photo_path);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[project.name, status, line, when, project.latest_note ? `Note: ${project.latest_note}` : null, project.synthetic ? 'Sample' : null]
        .filter(Boolean)
        .join('. ')}
      onPress={() => router.push({ pathname: '/project/[id]', params: { id: project.id } })}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <Image source={{ uri: thumbnail }} style={styles.thumb} contentFit="cover" recyclingKey={project.id} />
      <View style={styles.text}>
        <View style={styles.titleRow}>
          <AppText variant="action" numberOfLines={1} style={styles.name}>
            {project.name}
          </AppText>
          <StatusTag status={project.status} />
        </View>
        <AppText variant="detail" color={colors.text3} numberOfLines={1}>
          {line} · {when}
        </AppText>
        {project.latest_note ? (
          <AppText variant="detail" color={colors.text2} numberOfLines={2}>
            “{project.latest_note}”
          </AppText>
        ) : null}
        {project.synthetic ? <SampleTag /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  list: { paddingHorizontal: space.margin, paddingBottom: space.margin },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.gap, paddingVertical: space.gap, minHeight: size.tap },
  rowPressed: { opacity: 0.7 },
  thumb: { width: 64, height: 64, borderRadius: radius.control, backgroundColor: colors.surface },
  text: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flexShrink: 1 },
  empty: { paddingTop: 48, gap: space.margin },
  filter: { marginTop: space.gap, marginBottom: 4 },
});
