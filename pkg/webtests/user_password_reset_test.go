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

package webtests

import (
	"encoding/json"
	"net/http"
	"testing"

	"code.vikunja.io/api/pkg/config"
	"code.vikunja.io/api/pkg/db"
	apiv1 "code.vikunja.io/api/pkg/routes/api/v1"
	"code.vikunja.io/api/pkg/user"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPublicPasswordResetDisabled(t *testing.T) {
	previous := config.ServiceEnablePasswordReset.Get()
	config.ServiceEnablePasswordReset.Set(false)
	t.Cleanup(func() { config.ServiceEnablePasswordReset.Set(previous) })

	for _, version := range []struct {
		prefix       string
		errorMessage string
	}{
		{"/api/v1", "message"},
		{"/api/v2", "detail"},
	} {
		t.Run(version.prefix, func(t *testing.T) {
			e, err := setupTestEnv()
			require.NoError(t, err)

			t.Run("does not issue a reset token", func(t *testing.T) {
				rec := humaRequest(t, e, http.MethodPost, version.prefix+"/user/password/token", `{"email":"user1@example.com"}`, "", "")
				require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
				var body map[string]any
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				assert.Equal(t, "Password reset is disabled on this instance.", body[version.errorMessage])
				db.AssertMissing(t, "user_tokens", map[string]any{"user_id": testuser1.ID, "kind": user.TokenPasswordReset})
			})

			t.Run("rejects an existing reset token", func(t *testing.T) {
				rec := humaRequest(t, e, http.MethodPost, version.prefix+"/user/password/reset", `{"token":"passwordresettesttoken","new_password":"12345678"}`, "", "")
				require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
				var body map[string]any
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				assert.Equal(t, "Password reset is disabled on this instance.", body[version.errorMessage])
				db.AssertExists(t, "user_tokens", map[string]any{"id": 1, "kind": user.TokenPasswordReset}, false)
			})

			t.Run("advertises that password reset is disabled", func(t *testing.T) {
				rec := humaRequest(t, e, http.MethodGet, version.prefix+"/info", "", "", "")
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				var body struct {
					Auth struct {
						Local map[string]any `json:"local"`
					} `json:"auth"`
				}
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				assert.Equal(t, false, body.Auth.Local["password_reset_enabled"])
			})
		})
	}
}

func TestUserPasswordReset(t *testing.T) {
	t.Run("Normal password reset test", func(t *testing.T) {
		rec, err := newTestRequest(t, http.MethodPost, apiv1.UserResetPassword, `{
	"new_password": "12345678",
	"token": "passwordresettesttoken"
}`, nil, nil)
		require.NoError(t, err)
		assert.Contains(t, rec.Body.String(), `The password was updated successfully.`)
	})
	t.Run("Empty payload", func(t *testing.T) {
		_, err := newTestRequest(t, http.MethodPost, apiv1.UserResetPassword, `{}`, nil, nil)
		require.Error(t, err)
		assert.Equal(t, http.StatusBadRequest, getHTTPErrorCode(err))
	})
	t.Run("No new password", func(t *testing.T) {
		_, err := newTestRequest(t, http.MethodPost, apiv1.UserResetPassword, `{
	"new_password": "",
	"token": "passwordresettesttoken"
}`, nil, nil)
		require.Error(t, err)
		assertHandlerErrorCode(t, err, user.ErrCodeNoUsernamePassword)
	})
	t.Run("Invalid password reset token", func(t *testing.T) {
		_, err := newTestRequest(t, http.MethodPost, apiv1.UserResetPassword, `{
	"new_password": "12345678",
	"token": "invalidtoken"
}`, nil, nil)
		require.Error(t, err)
		assertHandlerErrorCode(t, err, user.ErrCodeInvalidPasswordResetToken)
	})
	t.Run("Password too short", func(t *testing.T) {
		_, err := newTestRequest(t, http.MethodPost, apiv1.UserResetPassword, `{
	"new_password": "1234567",
	"token": "passwordresettesttoken"
}`, nil, nil)
		require.Error(t, err)
		assert.Equal(t, http.StatusPreconditionFailed, getHTTPErrorCode(err))
	})
	t.Run("Disabled user cannot reset password", func(t *testing.T) {
		_, err := newTestRequest(t, http.MethodPost, apiv1.UserResetPassword, `{
	"new_password": "12345678",
	"token": "disableduserpasswordresettoken"
}`, nil, nil)
		require.Error(t, err)
		assertHandlerErrorCode(t, err, user.ErrCodeAccountDisabled)
	})
}
