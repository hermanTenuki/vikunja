// Vikunja is a to-do list application to facilitate your life.
// Copyright 2018-present Vikunja and contributors. All rights reserved.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package models

import (
	"context"
	"slices"
	"testing"
	"time"

	"code.vikunja.io/api/pkg/db"
	"code.vikunja.io/api/pkg/events"
	"code.vikunja.io/api/pkg/user"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"xorm.io/xorm"
)

func TestTaskBucket_Update(t *testing.T) {
	u := &user.User{ID: 1}

	t.Run("full bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        1,
			BucketID:      2, // Bucket 2 already has 3 tasks and a limit of 3
			ProjectViewID: 4,
			ProjectID:     1, // In actual web requests set via the url
		}

		err := tb.Update(s, u)
		require.Error(t, err)
		assert.True(t, IsErrBucketLimitExceeded(err))
	})
	t.Run("full bucket but not changing the bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        4,
			BucketID:      2, // Bucket 2 already has 3 tasks and a limit of 3
			ProjectViewID: 4,
			ProjectID:     1, // In actual web requests set via the url
		}
		err := tb.Update(s, u)
		require.NoError(t, err)
	})
	t.Run("no-op move ignores a task from the body", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		events.ClearDispatchedEvents()
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        4,
			BucketID:      2, // Task 4 is already in bucket 2
			ProjectViewID: 4,
			ProjectID:     1,
			Task:          &Task{ID: 34, ProjectID: 1}, // Not readable by user 1
		}
		err := tb.Update(s, u)
		require.NoError(t, err)
		require.NoError(t, s.Commit())
		events.DispatchPending(context.Background(), s)

		assert.Nil(t, tb.Task)
		assert.Zero(t, events.CountDispatchedEvents((&TaskUpdatedEvent{}).Name()))
	})
	t.Run("move dispatches the stored task, not the body's", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		events.ClearDispatchedEvents()
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        1,
			BucketID:      3,
			ProjectViewID: 4,
			ProjectID:     1,
			Task:          &Task{ID: 34, ProjectID: 1},
		}
		err := tb.Update(s, u)
		require.NoError(t, err)
		require.NoError(t, s.Commit())
		events.DispatchPending(context.Background(), s)

		require.NotNil(t, tb.Task)
		assert.Equal(t, int64(1), tb.Task.ID)
		dispatched := events.GetDispatchedEvents((&TaskUpdatedEvent{}).Name())
		require.Len(t, dispatched, 1)
		assert.Equal(t, int64(1), dispatched[0].(*TaskUpdatedEvent).Task.ID)
	})
	t.Run("bucket on other project view", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        1,
			BucketID:      4, // Bucket 4 belongs to project 2
			ProjectViewID: 4,
			ProjectID:     1, // In actual web requests set via the url
		}
		err := tb.Update(s, u)
		require.Error(t, err)
		assert.True(t, IsErrBucketDoesNotBelongToProject(err))
	})
	t.Run("task moved out of the view's project after the permission check", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        1,
			BucketID:      3,
			ProjectViewID: 4,
			ProjectID:     1,
		}
		can, err := tb.CanUpdate(s, u)
		require.NoError(t, err)
		require.True(t, can)

		// User 1 can write to project 10 through a share, so only the view fit fails.
		_, err = s.ID(1).Cols("project_id", "index").Update(&Task{
			ProjectID: 10,
			Index:     9999,
		})
		require.NoError(t, err)

		err = tb.Update(s, u)
		require.ErrorIs(t, err, ErrGenericForbidden{})
		require.NoError(t, s.Commit())

		db.AssertExists(t, "tasks", map[string]interface{}{
			"id":   1,
			"done": false,
		}, false)
		db.AssertMissing(t, "task_buckets", map[string]interface{}{
			"task_id":   1,
			"bucket_id": 3,
		})
	})
	t.Run("moving a task to the done bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		second := createSecondKanbanView(t, u)
		s := db.NewSession()
		defer s.Close()

		require.NoError(t, upsertTaskPosition(s, &TaskPosition{
			TaskID:        1,
			ProjectViewID: 4,
			Position:      250,
		}))
		require.NoError(t, upsertTaskPosition(s, &TaskPosition{
			TaskID:        1,
			ProjectViewID: second.ID,
			Position:      300,
		}))
		require.NoError(t, upsertTaskPosition(s, &TaskPosition{
			TaskID:        2,
			ProjectViewID: second.ID,
			Position:      100,
		}))
		tb := &TaskBucket{
			TaskID:        1,
			BucketID:      3, // Bucket 3 is the done bucket
			ProjectViewID: 4,
			ProjectID:     1, // In actual web requests set via the url
		}
		err := tb.Update(s, u)
		require.NoError(t, err)
		err = s.Commit()
		require.NoError(t, err)
		assert.True(t, tb.Task.Done)
		require.Len(t, tb.Task.Positions, 1)
		assert.Equal(t, second.ID, tb.Task.Positions[0].ProjectViewID)
		assert.Less(t, tb.Task.Positions[0].Position, float64(100))

		db.AssertExists(t, "tasks", map[string]interface{}{
			"id":   1,
			"done": true,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":   1,
			"bucket_id": 3,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":         1,
			"project_view_id": second.ID,
			"bucket_id":       second.DoneBucketID,
		}, false)
		db.AssertExists(t, "task_positions", map[string]interface{}{
			"task_id":         1,
			"project_view_id": 4,
			"position":        250,
		}, false)
		db.AssertExists(t, "task_positions", map[string]interface{}{
			"task_id":         1,
			"project_view_id": second.ID,
			"position":        tb.Task.Positions[0].Position,
		}, false)
	})
	t.Run("move done task out of done bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        2,
			BucketID:      1, // Bucket 1 is the default bucket
			ProjectViewID: 4,
			ProjectID:     1, // In actual web requests set via the url
		}
		err := tb.Update(s, u)
		require.NoError(t, err)
		err = s.Commit()
		require.NoError(t, err)
		assert.False(t, tb.Task.Done)

		db.AssertExists(t, "tasks", map[string]interface{}{
			"id":   tb.TaskID,
			"done": false,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":   tb.TaskID,
			"bucket_id": 1,
		}, false)
		db.AssertMissing(t, "task_buckets", map[string]interface{}{
			"task_id":   tb.TaskID,
			"bucket_id": 3,
		})
	})
	t.Run("moving a repeating task to the done bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{
			TaskID:        28,
			BucketID:      3, // Bucket 3 is the done bucket
			ProjectViewID: 4,
			ProjectID:     1, // In actual web requests set via the url
		}

		// Before running the TaskBucket Update we retrieve the task and execute
		// an updateDone to obtain the task with updated start/end/due dates
		// This way we can later match them with what happens after running TaskBucket Update
		u := &user.User{ID: 1}
		oldTask := &Task{ID: tb.TaskID}
		err := oldTask.ReadOne(s, u)
		require.NoError(t, err)
		updatedTask := &Task{ID: tb.TaskID}
		err = updatedTask.ReadOne(s, u)
		require.NoError(t, err)
		updatedTask.Done = true
		updateDone(oldTask, updatedTask) // updatedTask now contains the updated dates

		err = tb.Update(s, u)
		require.NoError(t, err)
		err = s.Commit()
		require.NoError(t, err)
		assert.False(t, tb.Task.Done)
		assert.Equal(t, int64(1), tb.BucketID) // This should be the actual bucket

		db.AssertExists(t, "tasks", map[string]interface{}{
			"id":   1,
			"done": false,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":   1,
			"bucket_id": 1,
		}, false)

		assert.Equal(t, updatedTask.DueDate.Unix(), tb.Task.DueDate.Unix())
		assert.Equal(t, updatedTask.StartDate.Unix(), tb.Task.StartDate.Unix())
		assert.Equal(t, updatedTask.EndDate.Unix(), tb.Task.EndDate.Unix())
	})
	t.Run("moving a repeating task from a non-default bucket to the done bucket moves it to the default bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		// Task 28 is a repeating task. Fixtures place it in bucket 1 (the
		// default bucket on view 4). Pre-position it in bucket 2 ("Doing")
		// using a raw update so we can bypass the bucket-2 limit check —
		// the limit check would otherwise block this setup step since
		// bucket 2 is already at its limit of 3 tasks.
		_, err := s.Where("task_id = ? AND project_view_id = ?", 28, 4).
			Cols("bucket_id").
			Update(&TaskBucket{BucketID: 2})
		require.NoError(t, err)

		tb := &TaskBucket{
			TaskID:          28,
			BucketID:        3, // Bucket 3 is the done bucket on view 4
			ProjectViewID:   4,
			ProjectID:       1,
			PlaceByPriority: true,
		}
		err = tb.Update(s, u)
		require.NoError(t, err)
		err = s.Commit()
		require.NoError(t, err)

		// Repeating task should have been re-opened by updateDone...
		assert.False(t, tb.Task.Done)

		// ...and routed to the DEFAULT bucket (1), not left in the source
		// bucket (2) and not placed in the done bucket (3).
		assert.Equal(t, int64(1), tb.BucketID)
		assert.Empty(t, tb.Task.Positions)

		db.AssertExists(t, "tasks", map[string]interface{}{
			"id":   28,
			"done": false,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":   28,
			"bucket_id": 1,
		}, false)
		db.AssertMissing(t, "task_buckets", map[string]interface{}{
			"task_id":   28,
			"bucket_id": 2,
		})
		db.AssertMissing(t, "task_buckets", map[string]interface{}{
			"task_id":   28,
			"bucket_id": 3,
		})
	})

	t.Run("moving a repeating task from a non-default bucket when no default bucket is configured preserves the original bucket", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		u := &user.User{ID: 1}

		// View 4 has default_bucket_id: 1 and done_bucket_id: 3.
		// Remove the default bucket to test fallback behavior.
		_, err := s.ID(4).Cols("default_bucket_id").Update(&ProjectView{DefaultBucketID: 0})
		require.NoError(t, err)

		// Task 28 is a repeating task. Pre-position it in bucket 2
		// using a raw update so we can bypass the bucket-2 limit check.
		_, err = s.Where("task_id = ? AND project_view_id = ?", 28, 4).
			Cols("bucket_id").
			Update(&TaskBucket{BucketID: 2})
		require.NoError(t, err)

		tb := &TaskBucket{
			TaskID:        28,
			BucketID:      3, // Bucket 3 is the done bucket on view 4
			ProjectViewID: 4,
			ProjectID:     1,
		}
		err = tb.Update(s, u)
		require.NoError(t, err)
		err = s.Commit()
		require.NoError(t, err)

		// Repeating task should have been re-opened by updateDone...
		assert.False(t, tb.Task.Done)

		// ...and routed back to the ORIGINAL bucket (2), not the default (1)
		// and not left in the done bucket (3).
		assert.Equal(t, int64(2), tb.BucketID)

		db.AssertExists(t, "tasks", map[string]interface{}{
			"id":   28,
			"done": false,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":   28,
			"bucket_id": 2,
		}, false)
		db.AssertMissing(t, "task_buckets", map[string]interface{}{
			"task_id":   28,
			"bucket_id": 1,
		})
		db.AssertMissing(t, "task_buckets", map[string]interface{}{
			"task_id":   28,
			"bucket_id": 3,
		})
	})

	t.Run("done task already in another view's done bucket", func(t *testing.T) {
		// Regression test: marking a task done syncs it into the done bucket
		// of every kanban view in the project. When the task already sits in
		// such a view's done bucket the sync is a no-op update, but on
		// MySQL/MariaDB an UPDATE that doesn't change the value reports 0
		// affected rows. The upsert then mistook that for "row missing" and
		// inserted, hitting the unique index with ErrTaskAlreadyExistsInBucket.
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		// A second manual kanban view on project 1. Creating it auto-generates
		// the To-Do/Doing/Done buckets and sets its done bucket.
		secondView := &ProjectView{
			Title:                   "Second Kanban",
			ProjectID:               1,
			ViewKind:                ProjectViewKindKanban,
			BucketConfigurationMode: BucketConfigurationModeManual,
		}
		err := secondView.Create(s, u)
		require.NoError(t, err)
		require.NotZero(t, secondView.DoneBucketID)

		// Pre-place task 1 in the second view's done bucket without going
		// through the done-sync, so the task itself is still open and view 4
		// still has it in its default bucket.
		_, err = s.Where("task_id = ? AND project_view_id = ?", 1, secondView.ID).
			Cols("bucket_id").
			Update(&TaskBucket{BucketID: secondView.DoneBucketID})
		require.NoError(t, err)

		// Moving task 1 into view 4's done bucket marks it done and triggers
		// the cross-view sync into the second view's done bucket, where it
		// already lives. This must succeed rather than error.
		tb := &TaskBucket{
			TaskID:        1,
			BucketID:      3, // done bucket on view 4
			ProjectViewID: 4,
			ProjectID:     1,
		}
		err = tb.Update(s, u)
		require.NoError(t, err)
		err = s.Commit()
		require.NoError(t, err)
		assert.True(t, tb.Task.Done)

		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":   1,
			"bucket_id": 3,
		}, false)
		db.AssertExists(t, "task_buckets", map[string]interface{}{
			"task_id":         1,
			"project_view_id": secondView.ID,
			"bucket_id":       secondView.DoneBucketID,
		}, false)
	})

	t.Run("saved filter: first task into empty limited bucket is allowed", func(t *testing.T) {
		// Regression test for #2672: on a saved-filter kanban view the bucket
		// limit was checked against the total number of tasks matching the
		// filter instead of the number of tasks actually in the target bucket,
		// so adding the first task to an empty limited bucket was wrongly
		// rejected with ErrBucketLimitExceeded.
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		// A saved filter matching many tasks; the filter total is well above
		// the bucket limit we set below.
		sf := &SavedFilter{
			Title:   "limit-filter",
			Filters: &TaskCollection{Filter: "done = false && project = 1"},
		}
		err := sf.Create(s, u)
		require.NoError(t, err)

		filterProjectID := getProjectIDFromSavedFilterID(sf.ID)

		view := &ProjectView{}
		exists, err := s.Where("project_id = ? AND view_kind = ?", filterProjectID, ProjectViewKindKanban).Get(view)
		require.NoError(t, err)
		require.True(t, exists)

		// All matching tasks are placed in the default bucket on creation;
		// pick three of them to move into a fresh, empty bucket.
		var defaultTasks []*TaskBucket
		err = s.Where("project_view_id = ?", view.ID).Find(&defaultTasks)
		require.NoError(t, err)
		require.GreaterOrEqual(t, len(defaultTasks), 3, "filter must match enough tasks to exceed the bucket limit")

		limitedBucket := &Bucket{
			Title:         "limited",
			ProjectViewID: view.ID,
			ProjectID:     filterProjectID,
			Limit:         2,
		}
		err = limitedBucket.Create(s, u)
		require.NoError(t, err)

		moveTaskToBucket := func(taskID int64) error {
			tb := &TaskBucket{
				TaskID:        taskID,
				BucketID:      limitedBucket.ID,
				ProjectViewID: view.ID,
				ProjectID:     filterProjectID,
			}
			return tb.Update(s, u)
		}

		// Moving the FIRST task into the empty bucket must succeed (0/2 -> 1/2).
		require.NoError(t, moveTaskToBucket(defaultTasks[0].TaskID))
		// The second one fills the bucket up to the limit (1/2 -> 2/2).
		require.NoError(t, moveTaskToBucket(defaultTasks[1].TaskID))
		// The third one would exceed the limit and must be rejected.
		err = moveTaskToBucket(defaultTasks[2].TaskID)
		require.Error(t, err)
		assert.True(t, IsErrBucketLimitExceeded(err))
	})

	t.Run("keep done timestamp when moving task between projects", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		u := &user.User{ID: 1}

		doneAt := time.Now().Round(time.Second)

		// Set a done timestamp on the task
		func() {
			s := db.NewSession()
			defer s.Close()
			_, err := s.ID(2).Cols("done_at").Update(&Task{DoneAt: doneAt})
			require.NoError(t, err)
			// User 1 is only a reader of project 9, but moves the task back out of it below.
			_, err = s.Where("user_id = ? AND project_id = ?", 1, 9).Cols("permission").Update(&ProjectUser{Permission: PermissionWrite})
			require.NoError(t, err)
			err = s.Commit()
			require.NoError(t, err)
		}()

		// Move the task to another project without a done bucket using Task.Update
		func() {
			s := db.NewSession()
			defer s.Close()
			task := &Task{ID: 2, Done: true, ProjectID: 9}
			err := task.Update(s, u)
			require.NoError(t, err)
			err = s.Commit()
			require.NoError(t, err)
		}()

		// Verify the task still has the same done timestamp
		func() {
			s := db.NewSession()
			defer s.Close()
			var task Task
			_, err := s.ID(2).Get(&task)
			require.NoError(t, err)
			assert.True(t, task.Done)
			assert.WithinDuration(t, doneAt, task.DoneAt, time.Second)
		}()

		// Move the task back to the original project with a done bucket using Task.Update
		func() {
			s := db.NewSession()
			defer s.Close()
			task := &Task{ID: 2, Done: true, ProjectID: 1}
			err := task.Update(s, u)
			require.NoError(t, err)
			err = s.Commit()
			require.NoError(t, err)
		}()

		// Verify the done timestamp is still preserved
		func() {
			s := db.NewSession()
			defer s.Close()
			var task Task
			_, err := s.ID(2).Get(&task)
			require.NoError(t, err)
			assert.True(t, task.Done)
			assert.WithinDuration(t, doneAt, task.DoneAt, time.Second)
		}()
	})
}

func TestTaskBucket_PlaceByPriority(t *testing.T) {
	const viewID = 4
	const targetBucket = 2
	u := &user.User{ID: 1}
	targetTasks := []int64{
		3,
		4,
		5,
		9,
	}
	mixedPriorities := [4]int64{
		4,
		1,
		4,
		2,
	}
	spacedRanks := [4]float64{
		100,
		250,
		300,
		500,
	}

	for _, tt := range []struct {
		name             string
		priority         int64
		targetPriorities [4]int64
		targetRanks      [4]float64
		completesTask    bool
		rebalanced       bool
		wantIndex        int
	}{
		{
			name:             "after the last matching priority among mixed priorities",
			priority:         4,
			targetPriorities: mixedPriorities,
			targetRanks:      spacedRanks,
			wantIndex:        3,
		},
		{
			name:     "between higher and lower priorities when moving into the done bucket",
			priority: 4,
			targetPriorities: [4]int64{
				5,
				3,
				2,
				0,
			},
			targetRanks:   spacedRanks,
			completesTask: true,
			wantIndex:     1,
		},
		{
			name:             "at the end with an unset priority and no matching card",
			targetPriorities: mixedPriorities,
			targetRanks:      spacedRanks,
			wantIndex:        4,
		},
		{
			name: "after the last card with an unset priority",
			targetPriorities: [4]int64{
				0,
				1,
				0,
				2,
			},
			targetRanks: spacedRanks,
			wantIndex:   3,
		},
		{
			name:             "at the beginning after rebalancing a small first rank",
			priority:         5,
			targetPriorities: mixedPriorities,
			targetRanks: [4]float64{
				MinPositionSpacing,
				250,
				300,
				500,
			},
			rebalanced: true,
		},
		{
			name:             "at the beginning after rebalancing missing ranks",
			priority:         5,
			targetPriorities: mixedPriorities,
			rebalanced:       true,
		},
		{
			name:             "between tied ranks after rebalancing",
			priority:         4,
			targetPriorities: mixedPriorities,
			targetRanks: [4]float64{
				100,
				250,
				300,
				300,
			},
			rebalanced: true,
			wantIndex:  3,
		},
		{
			name:             "before a previously unpositioned card",
			priority:         4,
			targetPriorities: mixedPriorities,
			targetRanks: [4]float64{
				100,
				250,
				300,
			},
			rebalanced: true,
			wantIndex:  3,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			db.LoadAndAssertFixtures(t)
			s := db.NewSession()
			defer s.Close()

			_, err := s.ID(targetBucket).Cols("limit").Update(&Bucket{})
			require.NoError(t, err)
			_, err = s.Where("task_id = ? AND project_view_id = ?", 9, viewID).
				Cols("bucket_id").Update(&TaskBucket{BucketID: targetBucket})
			require.NoError(t, err)
			if tt.completesTask {
				_, err = s.ID(viewID).Cols("done_bucket_id").Update(&ProjectView{DoneBucketID: targetBucket})
				require.NoError(t, err)
			}
			_, err = s.ID(1).Cols("priority").Update(&Task{Priority: tt.priority})
			require.NoError(t, err)
			require.NoError(t, upsertTaskPosition(s, &TaskPosition{
				TaskID:        1,
				ProjectViewID: viewID,
				Position:      75,
			}))
			for i, id := range targetTasks {
				_, err = s.ID(id).Cols("priority").Update(&Task{Priority: tt.targetPriorities[i]})
				require.NoError(t, err)
				if tt.targetRanks[i] != 0 {
					require.NoError(t, upsertTaskPosition(s, &TaskPosition{
						TaskID:        id,
						ProjectViewID: viewID,
						Position:      tt.targetRanks[i],
					}))
				}
			}

			move := &TaskBucket{
				TaskID:          1,
				BucketID:        targetBucket,
				ProjectViewID:   viewID,
				ProjectID:       1,
				PlaceByPriority: true,
			}
			require.NoError(t, move.Update(s, u))
			require.NotNil(t, move.Task)
			assert.Equal(t, tt.completesTask, move.Task.Done)
			require.Len(t, move.Task.Positions, 1)
			placement := move.Task.Positions[0]
			assert.Equal(t, int64(viewID), placement.ProjectViewID)
			assert.Equal(t, tt.rebalanced, placement.Rebalanced)

			// Retrying the same bucket must leave the persisted rank intact.
			require.NoError(t, move.Update(s, u))
			require.Nil(t, move.Task)
			require.NoError(t, s.Commit())

			fresh := db.NewSession()
			defer fresh.Close()
			collection := &TaskCollection{
				ProjectID:     1,
				ProjectViewID: viewID,
			}
			board, _, _, err := collection.ReadAll(fresh, u, "", 1, 25)
			require.NoError(t, err)
			var got []int64
			for _, bucket := range board.([]*Bucket) {
				if bucket.ID != targetBucket {
					continue
				}
				for _, task := range bucket.Tasks {
					got = append(got, task.ID)
					if task.ID == 1 {
						assert.InDelta(t, placement.Position, task.Position, MinPositionSpacing/100)
						assert.Equal(t, tt.completesTask, task.Done)
					}
				}
			}
			assert.Equal(t, slices.Insert(slices.Clone(targetTasks), tt.wantIndex, 1), got)
		})
	}
}

func TestTaskBucket_CanUpdate(t *testing.T) {
	u := &user.User{ID: 1}

	t.Run("task of the view's project", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{TaskID: 1, BucketID: 1, ProjectViewID: 4, ProjectID: 1}
		can, err := tb.CanUpdate(s, u)
		require.NoError(t, err)
		assert.True(t, can)
	})
	t.Run("task of another writable project", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		// User 1 can write project 10 (bucket 10, view 40) and task 1 (project 1).
		tb := &TaskBucket{TaskID: 1, BucketID: 10, ProjectViewID: 40, ProjectID: 10}
		can, err := tb.CanUpdate(s, u)
		require.NoError(t, err)
		assert.False(t, can)
	})
	t.Run("no write access to the bucket's project", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		tb := &TaskBucket{TaskID: 1, BucketID: 1, ProjectViewID: 4, ProjectID: 1}
		can, err := tb.CanUpdate(s, &user.User{ID: 15})
		require.NoError(t, err)
		assert.False(t, can)
	})

	savedFilterKanban := func(t *testing.T, s *xorm.Session) (bucket *Bucket) {
		sf := &SavedFilter{
			Title:   "undone",
			Filters: &TaskCollection{Filter: "done = false"},
		}
		require.NoError(t, sf.Create(s, u))

		filterProjectID := getProjectIDFromSavedFilterID(sf.ID)
		view := &ProjectView{}
		exists, err := s.Where("project_id = ? AND view_kind = ?", filterProjectID, ProjectViewKindKanban).Get(view)
		require.NoError(t, err)
		require.True(t, exists)

		bucket = &Bucket{Title: "target", ProjectViewID: view.ID, ProjectID: filterProjectID}
		require.NoError(t, bucket.Create(s, u))
		return bucket
	}

	t.Run("saved filter: task matching the filter", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		bucket := savedFilterKanban(t, s)
		tb := &TaskBucket{TaskID: 1, BucketID: bucket.ID, ProjectViewID: bucket.ProjectViewID, ProjectID: bucket.ProjectID}
		can, err := tb.CanUpdate(s, u)
		require.NoError(t, err)
		assert.True(t, can)
	})
	t.Run("saved filter: task not matching the filter", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		s := db.NewSession()
		defer s.Close()

		bucket := savedFilterKanban(t, s)
		// Task 2 is done.
		tb := &TaskBucket{TaskID: 2, BucketID: bucket.ID, ProjectViewID: bucket.ProjectViewID, ProjectID: bucket.ProjectID}
		can, err := tb.CanUpdate(s, u)
		require.NoError(t, err)
		assert.False(t, can)
	})
}

// staleEnteredAt is the value rows are seeded with, so that "set to now" and "kept" are told apart.
func staleEnteredAt() time.Time {
	return time.Now().Add(-48 * time.Hour)
}

// seedEnteredAt gives every task bucket row the given entered_at. The fixtures leave it NULL.
func seedEnteredAt(t *testing.T, enteredAt time.Time) {
	t.Helper()
	s := db.NewSession()
	defer s.Close()
	_, err := s.Where("task_id > 0").Cols("entered_at").Update(&TaskBucket{EnteredAt: enteredAt})
	require.NoError(t, err)
	require.NoError(t, s.Commit())
}

// enteredAtOf reads entered_at from the committed state. The zero time means NULL.
func enteredAtOf(t *testing.T, taskID, viewID int64) time.Time {
	t.Helper()
	s := db.NewSession()
	defer s.Close()
	tb := &TaskBucket{}
	found, err := s.Where("task_id = ? AND project_view_id = ?", taskID, viewID).Get(tb)
	require.NoError(t, err)
	require.Truef(t, found, "no task bucket for task %d in view %d", taskID, viewID)
	return tb.EnteredAt
}

func assertEnteredAtNow(t *testing.T, got time.Time, msgAndArgs ...interface{}) {
	t.Helper()
	assert.WithinDuration(t, time.Now(), got, time.Minute, msgAndArgs...)
}

func assertEnteredAtKept(t *testing.T, expected, got time.Time, msgAndArgs ...interface{}) {
	t.Helper()
	assert.WithinDuration(t, expected, got, 2*time.Second, msgAndArgs...)
}

// createSecondKanbanView adds a second manual kanban view to project 1 and puts the project's tasks into it.
func createSecondKanbanView(t *testing.T, u *user.User) *ProjectView {
	t.Helper()
	s := db.NewSession()
	defer s.Close()
	view := &ProjectView{
		Title:                   "Second Kanban",
		ProjectID:               1,
		ViewKind:                ProjectViewKindKanban,
		BucketConfigurationMode: BucketConfigurationModeManual,
	}
	require.NoError(t, view.Create(s, u))
	require.NoError(t, s.Commit())
	require.NotZero(t, view.DoneBucketID)
	return view
}

func TestTaskBucket_EnteredAt(t *testing.T) {
	u := &user.User{ID: 1}

	move := func(t *testing.T, tb *TaskBucket) {
		t.Helper()
		s := db.NewSession()
		defer s.Close()
		tb.ProjectID = 1
		require.NoError(t, tb.Update(s, u))
		require.NoError(t, s.Commit())
	}

	t.Run("moving to another bucket sets it and leaves other rows alone", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		stale := staleEnteredAt()
		seedEnteredAt(t, stale)

		move(t, &TaskBucket{TaskID: 3, BucketID: 1, ProjectViewID: 4}) // task 3 is in bucket 2

		assertEnteredAtNow(t, enteredAtOf(t, 3, 4))
		assertEnteredAtKept(t, stale, enteredAtOf(t, 4, 4))
	})
	t.Run("a client-sent entered_at is ignored", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)

		move(t, &TaskBucket{
			TaskID:        3,
			BucketID:      1,
			ProjectViewID: 4,
			EnteredAt:     time.Date(2001, 1, 1, 0, 0, 0, 0, time.UTC),
		})

		assertEnteredAtNow(t, enteredAtOf(t, 3, 4))
	})
	t.Run("moving into the same bucket keeps it", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		stale := staleEnteredAt()
		seedEnteredAt(t, stale)

		move(t, &TaskBucket{TaskID: 4, BucketID: 2, ProjectViewID: 4}) // task 4 is already in bucket 2

		assertEnteredAtKept(t, stale, enteredAtOf(t, 4, 4))
	})
	t.Run("changing only the position keeps it", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		stale := staleEnteredAt()
		seedEnteredAt(t, stale)

		s := db.NewSession()
		defer s.Close()
		require.NoError(t, updateTaskPosition(s, u, &TaskPosition{TaskID: 4, ProjectViewID: 4, Position: 7}))
		require.NoError(t, s.Commit())

		assertEnteredAtKept(t, stale, enteredAtOf(t, 4, 4))
	})
	t.Run("moving into the done bucket and out again sets it in every view", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		second := createSecondKanbanView(t, u)
		stale := staleEnteredAt()
		seedEnteredAt(t, stale)

		move(t, &TaskBucket{TaskID: 1, BucketID: 3, ProjectViewID: 4}) // task 1 is open in bucket 1

		assertEnteredAtNow(t, enteredAtOf(t, 1, 4))
		assertEnteredAtNow(t, enteredAtOf(t, 1, second.ID), "the done bucket of the other view")
		assertEnteredAtKept(t, stale, enteredAtOf(t, 2, second.ID))

		seedEnteredAt(t, stale)
		move(t, &TaskBucket{TaskID: 2, BucketID: 1, ProjectViewID: 4}) // task 2 is done in bucket 3

		assertEnteredAtNow(t, enteredAtOf(t, 2, 4))
	})
	t.Run("dragging a repeating task into the done bucket restarts it in every view", func(t *testing.T) {
		db.LoadAndAssertFixtures(t)
		second := createSecondKanbanView(t, u)
		stale := staleEnteredAt()
		seedEnteredAt(t, stale)

		// Task 28 repeats and is in the default bucket 1, so it ends up in the bucket it started in.
		tb := &TaskBucket{TaskID: 28, BucketID: 3, ProjectViewID: 4}
		move(t, tb)

		assert.EqualValues(t, 1, tb.BucketID)
		assertEnteredAtNow(t, enteredAtOf(t, 28, 4))
		assertEnteredAtNow(t, enteredAtOf(t, 28, second.ID))
		assertEnteredAtKept(t, stale, enteredAtOf(t, 1, 4))
	})

	t.Run("upsert", func(t *testing.T) {
		upsert := func(t *testing.T, taskID, bucketID int64) {
			t.Helper()
			s := db.NewSession()
			defer s.Close()
			require.NoError(t, (&TaskBucket{TaskID: taskID, ProjectViewID: 4, BucketID: bucketID}).upsert(s))
			require.NoError(t, s.Commit())
		}

		t.Run("same bucket keeps the stored value", func(t *testing.T) {
			db.LoadAndAssertFixtures(t)
			stale := staleEnteredAt()
			seedEnteredAt(t, stale)

			upsert(t, 4, 2) // task 4 is in bucket 2

			assertEnteredAtKept(t, stale, enteredAtOf(t, 4, 4))
		})
		t.Run("same bucket keeps NULL", func(t *testing.T) {
			db.LoadAndAssertFixtures(t)

			upsert(t, 4, 2)

			assert.True(t, enteredAtOf(t, 4, 4).IsZero())
		})
		t.Run("another bucket sets it", func(t *testing.T) {
			db.LoadAndAssertFixtures(t)
			seedEnteredAt(t, staleEnteredAt())

			upsert(t, 4, 1)

			assertEnteredAtNow(t, enteredAtOf(t, 4, 4))
		})
		t.Run("another bucket sets it on a NULL row", func(t *testing.T) {
			db.LoadAndAssertFixtures(t)

			upsert(t, 4, 1)

			assertEnteredAtNow(t, enteredAtOf(t, 4, 4))
		})
		t.Run("a new row gets it", func(t *testing.T) {
			db.LoadAndAssertFixtures(t)

			upsert(t, 47, 1) // task 47 has no row in view 4

			assertEnteredAtNow(t, enteredAtOf(t, 47, 4))
		})
		t.Run("the raw parameter reads back as the same instant in another time zone", func(t *testing.T) {
			db.LoadAndAssertFixtures(t)
			// time.Now() carries time.Local, which is what the raw upsert parameter is written with.
			previous := time.Local                           //nolint:gosmopolitan // the zone is the thing under test
			time.Local = time.FixedZone("test", 5*3600+1800) //nolint:gosmopolitan // same
			t.Cleanup(func() { time.Local = previous })      //nolint:gosmopolitan // same

			upsert(t, 47, 1)
			upsert(t, 4, 1)

			assertEnteredAtNow(t, enteredAtOf(t, 47, 4), "insert")
			assertEnteredAtNow(t, enteredAtOf(t, 4, 4), "conflict update")
		})
	})
}
