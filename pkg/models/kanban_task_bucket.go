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
	"fmt"
	"time"

	"code.vikunja.io/api/pkg/db"
	"code.vikunja.io/api/pkg/events"
	"code.vikunja.io/api/pkg/web"

	"xorm.io/xorm"
	"xorm.io/xorm/schemas"
)

// TaskBucket represents the relation between a task and a kanban bucket.
// A task can only appear once per project view which is ensured by a
// unique index on the combination of task_id and project_view_id.
type TaskBucket struct {
	BucketID int64   `xorm:"bigint not null index" json:"bucket_id" param:"bucket" doc:"The bucket to move the task into. On /api/v2 this is taken from the URL; a value in the body is ignored."`
	Bucket   *Bucket `xorm:"-" json:"bucket" readOnly:"true" doc:"The resolved target bucket, including its updated task count."`
	// The task which belongs to the bucket. Together with ProjectViewID
	// this field is part of a unique index to prevent duplicates.
	TaskID int64 `xorm:"bigint not null index unique(task_view)" json:"task_id" doc:"The id of the task to place in the bucket."`
	// The view this bucket belongs to. Combined with TaskID this forms a
	// unique index.
	ProjectViewID   int64 `xorm:"bigint not null index unique(task_view)" json:"project_view_id" param:"view" doc:"The view the bucket belongs to. On /api/v2 this is taken from the URL; a value in the body is ignored."`
	ProjectID       int64 `xorm:"-" json:"-" param:"project"`
	PlaceByPriority bool  `xorm:"-" json:"-"`
	Task            *Task `xorm:"-" json:"task" readOnly:"true" doc:"The task as it stands after the move, reflecting any done-state change."`
	// Never taken from the request: upsert always uses the current time.
	EnteredAt time.Time `xorm:"null 'entered_at'" json:"entered_at,omitzero" readOnly:"true" doc:"When the task entered its current bucket. Set by the server; ignored on write."`

	web.Permissions `xorm:"-" json:"-"`
	web.CRUDable    `xorm:"-" json:"-"`
}

func (b *TaskBucket) TableName() string {
	return "task_buckets"
}

func (b *TaskBucket) CanUpdate(s *xorm.Session, a web.Auth) (bool, error) {
	bucket := Bucket{
		ID:            b.BucketID,
		ProjectID:     b.ProjectID,
		ProjectViewID: b.ProjectViewID,
	}
	view, err := bucket.getOwnView(s)
	if err != nil {
		return false, err
	}
	can, err := canWriteBucketProject(s, view.ProjectID, a)
	if err != nil || !can {
		return false, err
	}

	// The task comes from the request body and may live in a different
	// project than the bucket, so it needs its own write check.
	task := &Task{ID: b.TaskID}
	can, err = task.CanWrite(s, a)
	if err != nil || !can {
		return false, err
	}

	return taskFitsView(s, a, view, b.TaskID)
}

func (b *TaskBucket) upsert(s *xorm.Session) (err error) {
	// A native upsert moves the task in one atomic statement, without
	// depending on the affected-row count (MySQL/MariaDB report 0 affected
	// rows for an unchanged value).
	//
	// entered_at only changes when the bucket actually changes, because not
	// every caller checks for a same-bucket move first. The existing row is
	// referenced by the bare table name: unqualified columns are ambiguous with
	// excluded.* on postgres, and the schema qualifier is not allowed here.
	onConflict := "ON CONFLICT (task_id, project_view_id) DO UPDATE SET " +
		"entered_at = CASE WHEN task_buckets.bucket_id <> excluded.bucket_id THEN excluded.entered_at ELSE task_buckets.entered_at END, " +
		"bucket_id = excluded.bucket_id"
	if db.Type() == schemas.MYSQL {
		// MySQL evaluates the assignments left to right on the already updated
		// row, so entered_at has to be assigned before bucket_id.
		onConflict = "ON DUPLICATE KEY UPDATE " +
			"entered_at = IF(bucket_id <> VALUES(bucket_id), VALUES(entered_at), entered_at), " +
			"bucket_id = VALUES(bucket_id)"
	}

	// Raw SQL bypasses xorm's bean-based table-name handling, so qualify the
	// table ourselves to honor a configured postgres schema (database.schema).
	table := s.Engine().TableName(b, true)
	query := "INSERT INTO " + table + " (task_id, project_view_id, bucket_id, entered_at) VALUES (?, ?, ?, ?) " + onConflict
	_, err = s.Exec(query, b.TaskID, b.ProjectViewID, b.BucketID, time.Now())
	return
}

// resetTaskBucketsEnteredAt restarts the time-in-bucket counter of a task in all its views.
func resetTaskBucketsEnteredAt(s *xorm.Session, taskID int64) (err error) {
	_, err = s.
		Where("task_id = ?", taskID).
		Cols("entered_at").
		Update(&TaskBucket{EnteredAt: time.Now()})
	return
}

// updateTaskBucket is internally used to actually do the update.
func updateTaskBucket(s *xorm.Session, a web.Auth, b *TaskBucket, prependInOtherViews bool) (err error) {
	oldTaskBucket := &TaskBucket{}
	_, err = s.
		Where("task_id = ? AND project_view_id = ?", b.TaskID, b.ProjectViewID).
		Get(oldTaskBucket)
	if err != nil {
		return
	}

	if oldTaskBucket.BucketID == b.BucketID {
		// no need to do anything
		return
	}

	view, err := GetProjectViewByIDAndProject(s, b.ProjectViewID, b.ProjectID)
	if err != nil {
		return err
	}

	bucket, err := getBucketByID(s, b.BucketID)
	if err != nil {
		return err
	}

	// If there is a bucket set, make sure they belong to the same project as the task
	if view.ID != bucket.ProjectViewID {
		return ErrBucketDoesNotBelongToProjectView{
			ProjectViewID: view.ID,
			BucketID:      bucket.ID,
		}
	}

	task := &Task{ID: b.TaskID}
	err = task.ReadOne(s, a)
	if err != nil {
		return err
	}

	// Check the bucket limit
	// Only check the bucket limit if the task is being moved between buckets, allow reordering the task within a bucket
	if b.BucketID != 0 && b.BucketID != oldTaskBucket.BucketID {
		taskCount, err := checkBucketLimit(s, a, task, bucket, view, 0)
		if err != nil {
			return err
		}
		bucket.Count = taskCount
	}

	var updateBucket = true

	// mark task done if moved into or out of the done bucket
	// Only change the done state if the task's done value actually changes
	var doneChanged bool
	if view.DoneBucketID != 0 {
		if view.DoneBucketID == b.BucketID && !task.Done {
			doneChanged = true
			task.Done = true
			if task.isRepeating() {
				// The counter restarts for every completed repeat, even if the bucket stays the same.
				err = resetTaskBucketsEnteredAt(s, task.ID)
				if err != nil {
					return
				}
				oldTask := *task
				oldTask.Done = false
				updateDone(&oldTask, task)
				// A repeating task doesn't stay in the done bucket; route
				// it back to the view's default bucket so the user sees
				// the next iteration waiting in the "To-Do" column.
				if view.DefaultBucketID != 0 {
					b.BucketID = view.DefaultBucketID
				} else {
					b.BucketID = oldTaskBucket.BucketID
				}
				// The task is already in the correct bucket, so there is
				// nothing to move and no count to bump.
				if b.BucketID == oldTaskBucket.BucketID {
					updateBucket = false
				}
			}
		}

		if oldTaskBucket.BucketID == view.DoneBucketID && task.Done && b.BucketID != view.DoneBucketID {
			doneChanged = true
			task.Done = false
		}
	}

	if doneChanged {
		if task.Done {
			task.DoneAt = time.Now()
		} else {
			task.DoneAt = time.Time{}
		}
		_, err = s.Where("id = ?", task.ID).
			Cols(
				"done",
				"due_date",
				"start_date",
				"end_date",
				"done_at",
			).
			Update(task)
		if err != nil {
			return
		}

		err = task.updateReminders(s, task)
		if err != nil {
			return
		}

		if task.Done {
			if err = syncTaskToOtherDoneBuckets(s, a, task, view, prependInOtherViews); err != nil {
				return err
			}
		}
	}

	if updateBucket {
		err = b.upsert(s)
		if err != nil {
			return
		}
		bucket.Count++
	}

	b.Task = task
	b.Bucket = bucket

	return
}

func syncTaskToOtherDoneBuckets(s *xorm.Session, a web.Auth, task *Task, sourceView *ProjectView, prepend bool) error {
	views := []*ProjectView{}
	err := s.
		Where("project_id = ? AND view_kind = ? AND bucket_configuration_mode = ? AND id != ? AND done_bucket_id != 0",
			sourceView.ProjectID, ProjectViewKindKanban, BucketConfigurationModeManual, sourceView.ID).
		Find(&views)
	if err != nil {
		return err
	}

	for _, view := range views {
		bucket := &TaskBucket{
			TaskID:        task.ID,
			ProjectViewID: view.ID,
			BucketID:      view.DoneBucketID,
		}
		if prepend {
			alreadyInDone, err := s.Exist(bucket)
			if err != nil {
				return err
			}
			if alreadyInDone {
				continue
			}
			tp, err := prependTaskPosition(s, a, task.ID, view.ID)
			if err != nil {
				return err
			}
			task.Positions = append(task.Positions, tp)
		}
		if err := bucket.upsert(s); err != nil {
			return err
		}
	}

	return nil
}

// Update is the handler to update a task bucket
// @Summary Update a task bucket
// @Description Updates a task in a bucket
// @tags task
// @Accept json
// @Produce json
// @Security JWTKeyAuth
// @Param project path int true "Project ID"
// @Param view path int true "Project View ID"
// @Param bucket path int true "Bucket ID"
// @Param taskBucket body models.TaskBucket true "The id of the task you want to move into the bucket."
// @Success 200 {object} models.TaskBucket "The updated task bucket."
// @Failure 400 {object} web.HTTPError "Invalid task bucket object provided."
// @Failure 500 {object} models.Message "Internal error"
// @Router /projects/{project}/views/{view}/buckets/{bucket}/tasks [post]
func (b *TaskBucket) Update(s *xorm.Session, a web.Auth) (err error) {
	// Bound from the body; a no-op move would otherwise dispatch the client's task object.
	b.Task = nil
	b.Bucket = nil

	view, err := GetProjectViewByID(s, b.ProjectViewID)
	if err != nil {
		return err
	}
	if _, err = lockProjectViewsForPositionUpdate(s, view.ProjectID); err != nil {
		return err
	}
	if err = lockTaskInView(s, a, view, b.TaskID); err != nil {
		return err
	}

	requestedBucket := b.BucketID
	err = updateTaskBucket(s, a, b, true)
	if err != nil {
		return err
	}

	if b.Task != nil {
		if b.PlaceByPriority && b.BucketID == requestedBucket && view.ProjectID > 0 &&
			view.BucketConfigurationMode == BucketConfigurationModeManual {
			position, err := placeTaskByBucketPriority(s, a, view, b)
			if err != nil {
				return err
			}
			b.Task.Positions = append(b.Task.Positions, position)
		}
		events.DispatchOnCommit(s, &TaskUpdatedEvent{
			Task: b.Task,
			Doer: doerFromAuth(s, a),
		})
	}
	return nil
}

func placeTaskByBucketPriority(s *xorm.Session, a web.Auth, view *ProjectView, b *TaskBucket) (*TaskPosition, error) {
	position, found, err := b.positionByPriority(s)
	if err != nil {
		return nil, err
	}
	tp := &TaskPosition{
		TaskID:        b.TaskID,
		ProjectViewID: view.ID,
	}
	if !found {
		// Heal missing ranks and open a gap before inserting the task into the chosen slot.
		if err := RecalculateTaskPositions(s, view, a); err != nil {
			return nil, fmt.Errorf("rebalance positions in view %d for bucket move: %w", view.ID, err)
		}
		tp.Rebalanced = true
		position, found, err = b.positionByPriority(s)
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, fmt.Errorf("no space for task %d in bucket %d after recalculating positions", b.TaskID, b.BucketID)
		}
	}
	tp.Position = position
	if err := updateTaskPosition(s, a, tp); err != nil {
		return nil, fmt.Errorf("place task %d in bucket %d by priority: %w", b.TaskID, b.BucketID, err)
	}
	return tp, nil
}

func (b *TaskBucket) positionByPriority(s *xorm.Session) (position float64, found bool, err error) {
	var cards []struct {
		Priority int64
		Position *float64
	}
	err = s.Table("task_buckets").
		Select("tasks.priority, task_positions.position").
		Join("INNER", "tasks", "tasks.id = task_buckets.task_id").
		Join("LEFT", "task_positions", "task_positions.task_id = tasks.id AND task_positions.project_view_id = task_buckets.project_view_id").
		Where("task_buckets.project_view_id = ? AND task_buckets.bucket_id = ? AND tasks.id <> ?", b.ProjectViewID, b.BucketID, b.TaskID).
		And("tasks.project_id = ?", b.ProjectID).
		And(taskNotDeletedCond("tasks")).
		// Like the board read, use position then task ID, with missing ranks last.
		OrderBy("CASE WHEN task_positions.position IS NULL THEN 1 ELSE 0 END, task_positions.position, tasks.id").
		Find(&cards)
	if err != nil {
		return 0, false, fmt.Errorf("read positions in bucket %d: %w", b.BucketID, err)
	}
	if len(cards) == 0 {
		return calculateDefaultPosition(b.TaskID, 0), true, nil
	}
	// Search from the end so the last match takes precedence over any lower-priority card.
	insertAt := len(cards)
	for i := len(cards) - 1; i >= 0; i-- {
		if cards[i].Priority == b.Task.Priority {
			insertAt = i + 1
			break
		}
		if cards[i].Priority < b.Task.Priority {
			insertAt = i
		}
	}
	if insertAt == 0 {
		first := cards[0].Position
		if first == nil {
			return 0, false, nil
		}
		position = *first / 2
		return position, position >= MinPositionSpacing && *first-position >= MinPositionSpacing, nil
	}
	left := cards[insertAt-1].Position
	if left == nil {
		return 0, false, nil
	}
	if insertAt == len(cards) {
		position = *left + calculateDefaultPosition(1, 0)
		return position, position >= MinPositionSpacing && position > *left, nil
	}
	right := cards[insertAt].Position
	if right == nil {
		return 0, false, nil
	}
	position = *left + (*right-*left)/2
	return position, position >= MinPositionSpacing && position-*left >= MinPositionSpacing && *right-position >= MinPositionSpacing, nil
}
